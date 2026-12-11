import type { LeaderHooks } from './interfaces/leader-hooks.interface';
import type { LocksLogger } from './interfaces/locks-logger.interface';
import type { Lock } from './lock';
import type { LeadershipLostReason } from './locks.types';
import { longTimeout } from './utils/long-timeout';
import { settleWithin } from './utils/settle-within';

/**
 * One @LeaderElection provider's campaign. Campaign steps run one at a time, in order.
 * onLeadershipAcquired runs on its own (it may loop until `lock.signal` aborts), so a lost
 * lease is reported and shutdown proceeds while it is still running. A new term waits for
 * the previous term's hook to return, so two terms' hooks never overlap; not leading
 * meanwhile is the safe state.
 */
export class Election {
  private lock: Lock | undefined;
  /** onLeadershipAcquired calls that haven't returned yet (the current or an ended term). */
  private readonly hooks = new Set<Promise<unknown>>();
  private cancelRetry: (() => void) | undefined;
  private stopped = false;
  private started = false;
  private chain: Promise<void> = Promise.resolve();

  constructor(
    private readonly acquire: (key: string, ttl: number) => Promise<Lock | null>,
    private readonly instance: LeaderHooks,
    private readonly name: string,
    readonly key: string,
    private readonly ttl: number,
    private readonly shutdownTimeout: number,
    private readonly logger: LocksLogger,
  ) {}

  get leading(): boolean {
    return this.lock?.held === true;
  }

  start(): void {
    if (this.started) return;

    this.started = true;
    this.campaign();
  }

  private enqueue(step: () => Promise<void>): Promise<void> {
    return (this.chain = this.chain.then(step).catch((error: unknown) => {
      this.logger.error(`${this.name}: leader election step failed`, error);
    }));
  }

  private retry(): void {
    if (this.stopped) return;

    this.cancelRetry?.();
    this.cancelRetry = longTimeout(() => this.campaign(), this.ttl / 3);
  }

  private campaign(): void {
    void this.enqueue(async () => {
      if (this.stopped || this.lock) return;

      if (this.hooks.size > 0) {
        // The previous term ended ('lost' or 'error') but its hook still runs: wait. A hook
        // that never returns keeps this instance out of the election (safe, but say so once).
        const warn = longTimeout(() => {
          this.logger.warn(
            `${this.name}: onLeadershipAcquired from a previous term of "${this.key}" is still running ` +
              `${this.ttl}ms after its term ended; this instance won't campaign again until it returns ` +
              '(return once lock.signal aborts)',
          );
        }, this.ttl);

        await Promise.allSettled(this.hooks);
        warn();

        if (this.stopped || this.lock) return;
      }

      let lock: Lock | null;

      try {
        lock = await this.acquire(this.key, this.ttl);
      } catch (error) {
        this.logger.warn(`${this.name}: leader election for "${this.key}" failed; retrying`, error);

        return this.retry();
      }

      if (!lock) return this.retry();

      if (this.stopped) {
        await lock.release().catch(() => {});

        return;
      }

      this.lock = lock;
      lock.signal.addEventListener('abort', () => this.onLost(lock), { once: true });
      const hook = (async () => this.instance.onLeadershipAcquired?.(lock.context))();

      this.hooks.add(hook);
      hook.then(
        () => this.hooks.delete(hook),
        (error: unknown) => {
          this.hooks.delete(hook);
          this.onHookFailed(lock, error);
        },
      );
    });
  }

  /** onLeadershipAcquired threw: abort the term's signal, report 'error', then release. */
  private onHookFailed(lock: Lock, error: unknown): void {
    this.logger.error(`${this.name}.onLeadershipAcquired failed; stepping down`, error);
    void this.enqueue(async () => {
      if (this.lock !== lock) return;

      this.lock = undefined;
      lock.abortSignal('error');
      await this.lost('error');
      await lock.release().catch(() => {});
      this.retry();
    });
  }

  /**
   * The lease was lost. Reported at once, even if onLeadershipAcquired is still running:
   * another instance may already lead, so the hook (watching `lock.signal`) must stop.
   */
  private onLost(lock: Lock): void {
    void this.enqueue(async () => {
      if (this.lock !== lock) return;

      this.lock = undefined;
      await this.lost('lost');
      this.retry();
    });
  }

  private async lost(reason: LeadershipLostReason): Promise<void> {
    try {
      await this.instance.onLeadershipLost?.(reason);
    } catch (error) {
      this.logger.error(`${this.name}.onLeadershipLost failed`, error);
    }
  }

  /**
   * Hand over: abort the term's signal (a hook looping on it returns), call
   * onLeadershipLost('shutdown'), wait for every hook still running (this term's and any
   * from an ended term), then release. Each wait is bounded by `shutdownTimeout`, so a hook
   * that never returns can't hang app.close().
   */
  async stop(): Promise<void> {
    this.stopped = true;
    this.cancelRetry?.();
    const lock = this.lock;

    if (lock) {
      this.lock = undefined;
      lock.abortSignal('shutdown');

      if (!(await settleWithin(this.lost('shutdown'), this.shutdownTimeout)))
        this.logger.warn(
          `${this.name}.onLeadershipLost('shutdown') still running after ${this.shutdownTimeout}ms`,
        );

      await this.waitForHooks();
      await lock.release().catch((error: unknown) => {
        this.logger.warn(`${this.name}: releasing leadership "${this.key}" failed`, error);
      });
    }
    // A hook from an ended term may still run even when this instance no longer leads.
    else await this.waitForHooks();

    // A campaign step still in flight releases what it gets (it sees `stopped`).
    await settleWithin(this.chain, this.shutdownTimeout);
  }

  private async waitForHooks(): Promise<void> {
    if (this.hooks.size === 0) return;

    if (!(await settleWithin(Promise.allSettled(this.hooks), this.shutdownTimeout)))
      this.logger.warn(
        `${this.name}.onLeadershipAcquired still running after ${this.shutdownTimeout}ms; releasing leadership anyway`,
      );
  }
}
