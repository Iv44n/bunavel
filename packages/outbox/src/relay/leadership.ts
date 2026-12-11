import type { OutboxLogger } from '../interfaces/outbox-logger.interface';
import type { LockLike, LocksLike } from '../utils/peers';
import { pause } from '../utils/timers';

/**
 * Single relay across instances, on `@bunavel/locks`: the instance that holds the lease
 * `key` runs the relay; the others retry every `ttl / 3`. Locks renews the lease while it's
 * held and aborts `lock.signal` when it's lost, which ends this term's relay loop. A new
 * leader may start while the old one's last publishes finish; their writes are fenced by
 * claim tokens, so the worst case is a duplicate publish, as with any lost lease.
 */
export class RelayLeadership {
  private current: LockLike | undefined;

  constructor(
    private readonly key: string,
    private readonly locks: LocksLike,
    private readonly logger: OutboxLogger,
  ) {}

  get leading(): boolean {
    return this.current !== undefined && !this.current.signal.aborted;
  }

  /** Run `lead(signal)` for each term this instance wins, until `stop` aborts. */
  async campaign(stop: AbortSignal, lead: (signal: AbortSignal) => Promise<void>): Promise<void> {
    const retryMs = Math.max(50, Math.floor(this.locks.ttl / 3));

    while (!stop.aborted) {
      let lock: LockLike | null = null;

      try {
        lock = await this.locks.acquire(this.key, { signal: stop });
      } catch (error) {
        if (!stop.aborted)
          this.logger.warn(`relay leader election for "${this.key}" failed; retrying`, error);
      }

      if (lock) {
        this.current = lock;
        this.logger.debug(`this instance runs the outbox relay ("${this.key}")`);

        try {
          await lead(AbortSignal.any([stop, lock.signal]));
        } finally {
          this.current = undefined;
          await lock.release().catch(() => {});
        }

        if (!stop.aborted) this.logger.warn(`lost the outbox relay lease "${this.key}"; retrying`);
      }

      await pause(retryMs, stop);
    }
  }
}
