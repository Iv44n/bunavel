import type { RedisClient } from 'bun';
import type { PubSubLogger } from '../interfaces/pubsub-logger.interface';

/**
 * Whether the subscriber connection is mid-change: its first connect, or a reconnect until
 * Bun's subscribing again is confirmed. RedisPubSub.ready() waits on it; each change ending
 * wakes the waiters.
 */
export class SubscriberReadiness {
  private waiters: Array<() => void> = [];
  private readonly reconnectListeners = new Set<() => void>();

  /** Calls `listener` each time the subscriber reconnects; returns a function that stops it. */
  onReconnect(listener: () => void): () => void {
    this.reconnectListeners.add(listener);

    return () => void this.reconnectListeners.delete(listener);
  }

  constructor(private readonly logger: () => PubSubLogger) {}

  /** The subscriber reconnected (what was published to it meanwhile is lost): tell each listener. */
  reconnected(): void {
    for (const listener of this.reconnectListeners)
      try {
        listener();
      } catch (error) {
        // One listener failing mustn't stop the others, nor the restore.
        this.logger().error('an onReconnect listener threw', error);
      }
  }
  private opening = false;
  private restoring = 0;

  /** No first connect nor restore after a reconnect is in progress. */
  get settled(): boolean {
    return !this.opening && this.restoring === 0;
  }

  /** Track the first connect: `opened` settles when it ends, either way. */
  opened(opened: Promise<unknown>): void {
    this.opening = true;
    void opened
      .finally(() => {
        this.opening = false;
        this.wake();
      })
      .catch(() => {});
  }

  /** A reconnect's restore starts; call the returned function once it ends, either way. */
  restore(): () => void {
    this.restoring++;

    return () => {
      this.restoring--;
      this.wake();
    };
  }

  /**
   * Resolves once `current()` is connected with no change in progress, or there is none;
   * rejects once `closed()` (RedisPubSub.ready()).
   */
  async until(current: () => RedisClient | undefined, closed: () => boolean): Promise<void> {
    for (;;) {
      if (closed()) throw new Error('RedisPubSub: closed');

      const sub = current();

      if (!sub) return;

      if (sub.connected && this.settled) return;

      await this.changed();
    }
  }

  /** Resolves at the next change (or wake()). */
  changed(): Promise<void> {
    return new Promise((resolve) => this.waiters.push(resolve));
  }

  wake(): void {
    for (const wake of this.waiters.splice(0)) wake();
  }
}
