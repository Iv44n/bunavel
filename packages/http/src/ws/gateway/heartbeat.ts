import type { WsClient } from '../client';
import type { CompiledGateway } from './gateway.types';

/** The close code and reason for a connection closed by `idleTimeout`. */
export const IDLE_CLOSE_CODE = 4408;
export const IDLE_CLOSE_REASON = 'Idle timeout';
/** Idle checks per idleTimeout period. */
const IDLE_TICKS = 4;

/**
 * One gateway's heartbeat and idle timeout: a timer per gateway (not per connection) over
 * its open connections. Each heartbeat round pings every connection (Bun's `ws.ping()`), and
 * a connection whose oldest unanswered ping is `timeout` ms old (no pong, no message since)
 * is terminated.
 */
export class ConnectionTimers {
  private readonly clients = new Set<WsClient>();
  private readonly timers: Array<ReturnType<typeof setInterval>> = [];
  private readonly checks = new Set<ReturnType<typeof setTimeout>>();

  constructor(private readonly gw: CompiledGateway) {}

  /** Whether the gateway uses a heartbeat or an idle timeout. */
  static needed(gw: CompiledGateway): boolean {
    return gw.heartbeat !== undefined || gw.idleTimeout !== undefined;
  }

  start(): void {
    const { heartbeat, idleTimeout } = this.gw;

    if (heartbeat) {
      const t = setInterval(() => this.ping(heartbeat.timeout), heartbeat.interval);

      t.unref();
      this.timers.push(t);
    }

    if (idleTimeout !== undefined) {
      const t = setInterval(() => this.idleTick(), Math.max(1, idleTimeout / IDLE_TICKS));

      t.unref();
      this.timers.push(t);
    }
  }

  stop(): void {
    for (const t of this.timers) clearInterval(t);

    for (const t of this.checks) clearTimeout(t);

    this.timers.length = 0;
    this.checks.clear();
    this.clients.clear();
  }

  add(client: WsClient): void {
    this.clients.add(client);
  }

  delete(client: WsClient): void {
    this.clients.delete(client);
  }

  /**
   * Pings every connection, and `timeout` ms later terminates those whose oldest unanswered
   * ping is at least that old. Each connection keeps when its first unanswered ping went
   * out, so later rounds don't reset it: any `timeout` works, longer than `interval` too.
   */
  private ping(timeout: number): void {
    const now = performance.now();

    for (const client of this.clients) {
      // A paused socket isn't read, so its pongs would never arrive.
      if (client.isPaused) {
        client._pingSince = undefined;
        continue;
      }

      client._pingSince ??= now;
      client.socket.ping();
    }

    const check = setTimeout(() => {
      this.checks.delete(check);
      this.reap(timeout);
    }, timeout);

    check.unref();
    this.checks.add(check);
  }

  private reap(timeout: number): void {
    const now = performance.now();

    for (const client of this.clients) {
      const since = client._pingSince;

      // A timer may fire a hair early: 1 ms of slack.
      if (since !== undefined && !client.isPaused && now - since >= timeout - 1) {
        // No close handshake with a dead peer: Bun runs close (1006) at once.
        client.socket.terminate();
      }
    }
  }

  private idleTick(): void {
    for (const client of this.clients) {
      if (client.isPaused) continue;

      // The first tick may come right after a message, so the limit is one tick more than a
      // period's: closed between idleTimeout and 1.25 × idleTimeout after the last message.
      if (++client._idle > IDLE_TICKS) {
        client._idle = Number.NEGATIVE_INFINITY;
        client.close(IDLE_CLOSE_CODE, IDLE_CLOSE_REASON);
      }
    }
  }
}
