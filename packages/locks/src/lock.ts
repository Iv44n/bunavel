import { longTimeout } from './duration';
import { LockLostError, type LockLossCause } from './errors';
import type { LockStore } from './store';

/**
 * What a lock-protected method (or leader) gets: the key, the fencing token and a signal
 * that aborts with a LockLostError if the lease is lost.
 */
export interface LockContext {
  readonly key: string;
  /**
   * Greater than every token issued for this key before. Send it with each write the lock
   * protects and have the write refuse a token lower than the last one it accepted.
   */
  readonly fencingToken: number;
  /** Aborts (reason: LockLostError) when the lease is lost or released at shutdown. */
  readonly signal: AbortSignal;
}

export interface LocksLogger {
  debug(message: string): void;
  warn(message: string, error?: unknown): void;
  error(message: string, error: unknown): void;
}

/** @internal What a Lock needs from the Locks service that issued it. */
export interface LockHost {
  readonly store: LockStore;
  readonly logger: LocksLogger;
  call<T>(method: 'acquire' | 'renew' | 'release', key: string, run: () => Promise<T>): Promise<T>;
  forget(lock: Lock, lost?: LockLostError): void;
}

type State = 'held' | 'released' | 'lost';

/**
 * A held lease. It renews itself every `ttl / 3` until `release()`. If a renewal is refused,
 * or `ttl` passes without one being confirmed, `signal` aborts with a LockLostError. Use
 * `await using lock = await locks.acquire(...)` to release it at the end of a block.
 */
export class Lock implements LockContext {
  readonly signal: AbortSignal;
  readonly #controller = new AbortController();
  readonly #host: LockHost;
  readonly #ttl: number;
  #state: State = 'held';
  #cancelBeat: (() => void) | undefined;
  #cancelDeadline: (() => void) | undefined;
  #context: LockContext | undefined;

  /** @internal Locks.acquire() creates locks. */
  constructor(
    host: LockHost,
    readonly key: string,
    readonly owner: string,
    readonly fencingToken: number,
    ttl: number,
    /** performance.now() when the acquire was sent: the lease runs from no later than that. */
    sentAt: number,
  ) {
    this.#host = host;
    this.#ttl = ttl;
    this.signal = this.#controller.signal;
    this.#armDeadline(sentAt);
    this.#scheduleBeat(ttl / 3 - (performance.now() - sentAt));
  }

  /** True until released or lost. */
  get held(): boolean {
    return this.#state === 'held';
  }

  /** A read-only view (key, token, signal) handed to decorated methods and leaders. */
  get context(): LockContext {
    return (this.#context ??= Object.freeze({
      key: this.key,
      fencingToken: this.fencingToken,
      signal: this.signal,
    }));
  }

  /**
   * Stop renewing and free the key. Resolves true if the store still had it as ours, false
   * if it was already lost, released or expired. Safe to call more than once.
   */
  release(): Promise<boolean> {
    if (this.#state !== 'held') return Promise.resolve(false);
    this.#state = 'released';
    this.#stop();
    this.#host.forget(this);
    return this.#host.call('release', this.key, () =>
      this.#host.store.release(this.key, this.owner),
    );
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await this.release();
  }

  /** @internal Shutdown: abort the signal (work must stop), then release. */
  async releaseForShutdown(): Promise<void> {
    if (this.#state !== 'held') return;
    this.abortSignal('shutdown');
    try {
      await this.release();
    } catch (e) {
      this.#host.logger.warn(`releasing "${this.key}" at shutdown failed`, e);
    }
  }

  /**
   * @internal Abort the signal (work must stop) while the lease is still held and renewed,
   * so nobody else takes it before the holder's cleanup (onLeadershipLost) has run. The
   * caller releases afterwards.
   */
  abortSignal(cause: 'shutdown' | 'error'): void {
    if (this.#state !== 'held' || this.signal.aborted) return;
    this.#controller.abort(new LockLostError(this.key, this.fencingToken, cause));
  }

  #stop(): void {
    this.#cancelBeat?.();
    this.#cancelDeadline?.();
    this.#cancelBeat = this.#cancelDeadline = undefined;
  }

  #lose(cause: LockLossCause): void {
    if (this.#state !== 'held') return;
    this.#state = 'lost';
    this.#stop();
    const error = new LockLostError(this.key, this.fencingToken, cause);
    this.#host.forget(this, error);
    this.#controller.abort(error);
    // On a deadline the store may still hold the lease (a slow renewal that did land, or
    // one still in flight): free it, so the next holder needn't wait out the ttl. The
    // release is owner-checked, so it can't touch someone else's lease.
    if (cause === 'deadline') this.#releaseQuietly();
  }

  #releaseQuietly(): void {
    void this.#host
      .call('release', this.key, () => this.#host.store.release(this.key, this.owner))
      .catch(() => {});
  }

  // The lease ends at the latest `ttl` after the last confirmed renewal was *sent* (the
  // store started its clock no earlier than that), so this deadline is never late.
  #armDeadline(sentAt: number): void {
    this.#cancelDeadline?.();
    this.#cancelDeadline = longTimeout(
      () => this.#lose('deadline'),
      sentAt + this.#ttl - performance.now(),
    );
  }

  #scheduleBeat(delay: number): void {
    this.#cancelBeat = longTimeout(() => void this.#renew(), Math.max(0, delay));
  }

  async #renew(): Promise<void> {
    if (this.#state !== 'held') return;
    const sentAt = performance.now();
    let renewed: boolean | undefined;
    try {
      renewed = await this.#host.call('renew', this.key, () =>
        this.#host.store.renew(this.key, this.owner, this.#ttl),
      );
    } catch (error) {
      // Retried at the next beat; the deadline aborts the signal if none gets through.
      this.#host.logger.warn(`renewing "${this.key}" failed; retrying`, error);
    }
    if (this.#state !== 'held') {
      // A renewal that landed after we gave the lock up (deadline): hand it back.
      if (renewed === true && this.#state === 'lost') this.#releaseQuietly();
      return;
    }
    if (renewed === false) return this.#lose('renewal');
    if (renewed === true) this.#armDeadline(sentAt);
    this.#scheduleBeat(this.#ttl / 3 - (performance.now() - sentAt));
  }
}
