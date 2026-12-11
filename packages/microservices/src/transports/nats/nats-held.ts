import { RpcConnectionError } from '../../exceptions/client.errors';
import type { ReplyHandler } from '../../interfaces/transport.interface';

/** Requests and events a client holds while disconnected, at most (default `maxHeld`). */
export const DEFAULT_MAX_HELD = 10_000;

/** A packet as it is published: its subject, its encoding, and a NatsRecord's headers. */
export interface Encoded {
  pattern: string;
  body: string | Uint8Array;
  /** The NatsRecord's headers, made NATS headers when published. */
  headers: unknown;
}

/** A request of the NATS client, from send() until its last reply. */
export interface Pending {
  handler: ReplyHandler;
  id: string;
  message: Encoded;
  /** Handed to nats.js while connected: a reconnect may have lost its reply. */
  sent: boolean;
}

export interface HeldEvent {
  kind: 'event';
  message: Encoded;
  resolve(): void;
  reject(error: Error): void;
  timer: ReturnType<typeof setTimeout> | undefined;
}

/** A request or an event waiting for the reconnect. */
export type Held = { kind: 'request'; entry: Pending } | HeldEvent;

/**
 * What the NATS client made while disconnected, in the order it was made (nats.js would drop
 * it), published after the reconnect. At most `max` items; an event waits `timeout` ms at most.
 */
export class HeldQueue {
  private items: Held[] = [];

  constructor(
    private readonly max: number,
    private readonly timeout: number,
  ) {}

  /** Hold a request; throws RpcConnectionError when the queue is full. */
  request(entry: Pending): void {
    this.push({ kind: 'request', entry });
  }

  /** Hold an event: resolves once it is published after the reconnect. */
  event(message: Encoded): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const item: HeldEvent = { kind: 'event', message, resolve, reject, timer: undefined };

      this.push(item);
      const ms = this.timeout;

      if (Number.isFinite(ms) && ms > 0)
        item.timer = setTimeout(() => {
          this.remove((h) => h === item);
          reject(new RpcConnectionError(`NATS: still disconnected after ${ms}ms (holdTimeout)`));
        }, ms);
    });
  }

  /** Forget a request (timed out or cancelled). */
  forget(entry: Pending): void {
    this.remove((h) => h.kind === 'request' && h.entry === entry);
  }

  /** Everything held, in order, emptying the queue. */
  take(): Held[] {
    const items = this.items.splice(0);

    for (const item of items) if (item.kind === 'event') clearTimeout(item.timer);

    return items;
  }

  /** Reject every held event (requests fail with the client's pending map). */
  rejectAll(error: Error): void {
    for (const item of this.take()) if (item.kind === 'event') item.reject(error);
  }

  private push(item: Held): void {
    if (this.items.length >= this.max)
      throw new RpcConnectionError(
        `NATS: disconnected, and ${this.max} messages already wait for the reconnect (maxHeld)`,
      );

    this.items.push(item);
  }

  private remove(match: (item: Held) => boolean): void {
    const i = this.items.findIndex(match);

    if (i === -1) return;

    const [item] = this.items.splice(i, 1);

    if (item?.kind === 'event') clearTimeout(item.timer);
  }
}
