import type { RequestScope } from '@bunavel/core';
import type { ServerWebSocket } from 'bun';
import type { User } from '../http/context';
import type { WsContext } from './context/ws-context';
import type { WsNamespace } from './namespace';
import { frame } from './wire';

export type SocketData = {
  /** Index into the compiled gateway table. */
  gateway: number;
  client: WsClient | undefined;
  /** Copied from the upgrade request's ctx.state (e.g. the authenticated user). */
  state: Map<unknown, unknown>;
  url: string;
  /** The upgrade request: what `ctx.req` and `ctx.headers` read on a message. */
  req?: Request;
  /** What the upgrade's guards set on ctx.user. */
  user?: unknown;
  /**
   * The connection's scope: a request-scoped gateway's, or one kept for request-scoped
   * message guards, interceptors or filters. Taken over from the upgrade request, ended on close.
   */
  scope: RequestScope | undefined;
  /** That gateway's instance for this connection. */
  instance?: object;
  /** Set for a socket upgraded with upgradeRaw(): it handles its own frames (no gateway). */
  raw?: RawSocketHandler;
};

/** A connection that speaks its own protocol over the socket (see upgradeRaw()). */
export interface RawSocketHandler {
  open(ws: ServerWebSocket<SocketData>): void;
  message(ws: ServerWebSocket<SocketData>, data: string | Buffer): void;
  close(ws: ServerWebSocket<SocketData>, code: number, reason: string): void;
  drain?(ws: ServerWebSocket<SocketData>): void;
}

let nextId = 0;

/** One wrapper per connection (allocated on open, never per message). */
export class WsClient {
  readonly id = `${process.pid.toString(36)}-${(nextId++).toString(36)}`;
  /** The connection's user: what the upgrade's guards set on ctx.user (message guards may change it). */
  user: User | undefined;
  /** @internal Set once the socket closed. */
  _closed = false;
  /** @internal Why its calls abort, once the socket closed. */
  _closeReason: DOMException | undefined;
  /**
   * @internal Heartbeat: when the oldest ping still unanswered was sent (performance.now());
   * undefined once a pong or a message arrived.
   */
  _pingSince: number | undefined = undefined;
  /** @internal Idle timeout: ticks since the last message. */
  _idle = 0;
  /** @internal Messages holding work an abort left running (see CallAbort.hold). */
  _held: Set<WsContext> | undefined;
  /** @internal Scoped messages still running: the connection closing holds them. */
  private running: Map<WsContext, Promise<unknown>> | undefined;
  private abort: AbortController | undefined;
  private drainWaiters: Array<() => void> | undefined;

  constructor(
    readonly socket: ServerWebSocket<SocketData>,
    /** The gateway's namespace: its path, and the rooms joined through this client. */
    readonly namespace: WsNamespace,
  ) {
    this.user = socket.data.user as User | undefined;
  }

  /** Values guards placed on ctx.state during the upgrade request. */
  get state(): Map<unknown, unknown> {
    return this.socket.data.state;
  }

  get url(): string {
    return this.socket.data.url;
  }

  get remoteAddress(): string {
    return this.socket.remoteAddress;
  }

  /** Aborts when the connection closes: the base of every message's `ctx.signal`. Built on first read. */
  get signal(): AbortSignal {
    if (!this.abort) {
      this.abort = new AbortController();

      if (this._closeReason) this.abort.abort(this._closeReason);
    }

    return this.abort.signal;
  }

  /** Whether the connection closed. */
  get closed(): boolean {
    return this._closed;
  }

  /**
   * Sends `{ event, data }` to this client and returns Bun's send status:
   * - `> 0`: bytes sent
   * - `-1`: queued, but the client is reading slower than you send (backpressure). Stop or
   *   slow down until the gateway's `handleDrain(client)` runs.
   * - `0`: dropped, because the connection is closed or already buffers more than the
   *   gateway's `backpressureLimit`
   *
   * `compress` applies permessage-deflate when the gateway enables `perMessageDeflate` and
   * the client negotiated it.
   */
  send(event: string, data?: unknown, compress = false): number {
    return this.socket.send(frame(event, data, undefined), compress);
  }

  /** Bytes queued for this client that Bun hasn't written to the socket yet. */
  get bufferedAmount(): number {
    return this.socket.getBufferedAmount();
  }

  /**
   * Stop reading this client's messages, so a fast sender sees TCP backpressure while you
   * catch up (messages already read are still delivered). Sending still works. The idle
   * timeout is suspended while paused, so a peer that vanished isn't noticed (no close,
   * no handleDisconnect) until resume().
   */
  pause(): void {
    this.socket.pause();
  }

  resume(): void {
    this.socket.resume();
  }

  get isPaused(): boolean {
    return this.socket.isPaused;
  }

  /** Join a room of this gateway. Fan-out happens natively in Bun via `server.publish`. */
  join(room: string): void {
    this.socket.subscribe(this.namespace.topic(room));
  }

  leave(room: string): void {
    this.socket.unsubscribe(this.namespace.topic(room));
  }

  isIn(room: string): boolean {
    return this.socket.isSubscribed(this.namespace.topic(room));
  }

  /**
   * Broadcast to a room of this gateway, excluding this client (and, with a WebSocket
   * adapter, to the room's members on other instances). Returns Bun's status for the local
   * fan-out: `0` if no one else is in the room here or the message was dropped for at least
   * one member, `-1` if at least one member is backpressured, otherwise the bytes sent.
   */
  broadcast(room: string, event: string, data?: unknown, compress = false): number {
    const topic = this.namespace.topic(room);
    const payload = frame(event, data, undefined);

    this.namespace.relay(topic, payload, compress);

    return this.socket.publish(topic, payload, compress);
  }

  close(code?: number, reason?: string): void {
    this.socket.close(code, reason);
  }

  /** Resolves once Bun has written this client's queued messages (or the connection closed). */
  drained(): Promise<void> {
    // Nothing queued: nothing to wait for (no drain event would come).
    if (this._closed || this.socket.getBufferedAmount() === 0) return Promise.resolve();

    return new Promise((resolve) => (this.drainWaiters ??= []).push(resolve));
  }

  /** @internal The socket drained: wake what waits for it. */
  _drain(): void {
    const waiters = this.drainWaiters;

    if (!waiters) return;

    this.drainWaiters = undefined;

    for (const wake of waiters) wake();
  }

  /** @internal A message's call holds work: kept until that work settles. */
  _hold(ctx: WsContext): void {
    const held = (this._held ??= new Set());

    held.add(ctx);
    void ctx._call?.settled()?.then(() => held.delete(ctx));
  }

  /** @internal A scoped message is running `work`: its close holds it on the message's call. */
  _track(ctx: WsContext, work: Promise<unknown>): void {
    const running = (this.running ??= new Map());

    running.set(ctx, work);
    const done = () => void running.delete(ctx);

    work.then(done, done);
  }

  /**
   * @internal The socket closed: abort its calls, hold the scoped messages still running
   * (the connection's scope ends once they settle), and wake what waits for a drain.
   */
  _close(code: number): void {
    this._closed = true;
    this._closeReason = new DOMException(`The WebSocket connection closed (${code})`, 'AbortError');
    this.abort?.abort(this._closeReason);

    if (this.running) for (const [ctx, work] of this.running) ctx._callAbort().hold(work);

    this._drain();
  }
}
