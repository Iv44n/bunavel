import type { RedisClient } from 'bun';
import type { PubSubLogger } from '../interfaces/pubsub-logger.interface';

const MAX_RECONNECT_DELAY = 30_000;
const WARN_INTERVAL = 30_000;

/**
 * Reconnects a subscriber connection Bun gave up on: at once, then with backoff from
 * `delay()` ms, doubling, capped at 30s. Warns at most every 30s.
 */
export class SubscriberReconnect {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private reconnecting = false;
  /** Failed reconnects since the last successful one. */
  private attempts = 0;
  private lastWarning = -Infinity;

  constructor(
    private readonly name: string,
    private readonly logger: () => PubSubLogger,
    private readonly delay: () => number,
    private readonly closed: () => boolean,
  ) {}

  /** The connection is back. */
  reset(): void {
    this.attempts = 0;
  }

  stop(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  /** onclose: Bun stopped reconnecting `sub`; Bun subscribes its channels again once it is back. */
  lost(sub: RedisClient, error: Error | undefined): void {
    if (this.closed() || this.timer || this.reconnecting) return;

    const delay =
      this.attempts === 0
        ? 0
        : Math.min(this.delay() * 2 ** (this.attempts - 1), MAX_RECONNECT_DELAY);

    this.attempts++;
    const now = Date.now();

    if (now - this.lastWarning >= WARN_INTERVAL) {
      this.lastWarning = now;
      this.logger().warn(
        `subscriber connection (${this.name}) closed: ${error?.message ?? 'unknown error'}; reconnecting`,
      );
    }

    this.timer = setTimeout(() => {
      this.timer = undefined;

      if (this.closed()) return;

      this.reconnecting = true;
      // A failure schedules the next, later try.
      sub.connect().then(
        () => {
          this.reconnecting = false;
        },
        (e: unknown) => {
          this.reconnecting = false;
          this.lost(sub, e instanceof Error ? e : new Error(String(e)));
        },
      );
    }, delay);
  }
}
