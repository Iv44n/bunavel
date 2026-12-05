import { BulkheadFullError, RateLimitedError } from './errors';

export interface BulkheadConfig {
  maxConcurrent: number;
  maxQueue: number;
  /** undefined: wait as long as it takes. */
  queueTimeoutMs: number | undefined;
}

type Waiter = {
  resolve: () => void;
  reject: (error: unknown) => void;
  timer: ReturnType<typeof setTimeout> | undefined;
  signal: AbortSignal | undefined;
  onAbort: (() => void) | undefined;
};

/** A bulkhead's live numbers. */
export interface BulkheadStats {
  name: string;
  active: number;
  queued: number;
  maxConcurrent: number;
  maxQueue: number;
}

/**
 * Caps concurrent calls: `maxConcurrent` run, `maxQueue` wait in FIFO order (for at most
 * `queueTimeout`), the rest are rejected with BulkheadFullError. In-process, as in Nest.
 */
export class BulkheadState {
  private active = 0;
  private readonly queue: Waiter[] = [];

  constructor(
    readonly name: string,
    readonly config: BulkheadConfig,
    private readonly onReject: (error: BulkheadFullError) => void,
  ) {}

  stats(): BulkheadStats {
    return {
      name: this.name,
      active: this.active,
      queued: this.queue.length,
      maxConcurrent: this.config.maxConcurrent,
      maxQueue: this.config.maxQueue,
    };
  }

  /** No free slot and no room in the queue: acquire() would throw. */
  isFull(): boolean {
    return this.active >= this.config.maxConcurrent && this.queue.length >= this.config.maxQueue;
  }

  /** Takes a slot: synchronously (returns undefined) when one is free, else waits for one. */
  acquire(signal: AbortSignal | undefined, source: string | undefined): Promise<void> | undefined {
    if (this.active < this.config.maxConcurrent) {
      this.active++;
      return undefined;
    }
    if (this.queue.length >= this.config.maxQueue) {
      throw this.reject('full', source);
    }
    if (signal?.aborted) return Promise.reject(signal.reason);
    return new Promise<void>((resolve, reject) => {
      const waiter: Waiter = { resolve, reject, timer: undefined, signal, onAbort: undefined };
      const leave = () => {
        const i = this.queue.indexOf(waiter);
        if (i !== -1) this.queue.splice(i, 1);
        this.cleanup(waiter);
      };
      const timeout = this.config.queueTimeoutMs;
      if (timeout !== undefined) {
        waiter.timer = setTimeout(() => {
          leave();
          reject(this.reject('queue-timeout', source));
        }, timeout);
      }
      if (signal) {
        waiter.onAbort = () => {
          leave();
          reject(signal.reason);
        };
        signal.addEventListener('abort', waiter.onAbort, { once: true });
      }
      this.queue.push(waiter);
    });
  }

  release(): void {
    const next = this.queue.shift();
    if (next) {
      // The slot passes straight to the next waiter: `active` stays the same.
      this.cleanup(next);
      next.resolve();
    } else {
      this.active--;
    }
  }

  private cleanup(w: Waiter): void {
    if (w.timer !== undefined) clearTimeout(w.timer);
    if (w.onAbort) w.signal!.removeEventListener('abort', w.onAbort);
  }

  private reject(reason: 'full' | 'queue-timeout', source: string | undefined): BulkheadFullError {
    const error = new BulkheadFullError(this.name, reason, this.active, this.queue.length, source);
    this.onReject(error);
    return error;
  }
}

export interface RateLimitConfig {
  /** Calls allowed per interval. */
  limit: number;
  intervalMs: number;
  /** Longest a call may wait for its turn before RateLimitedError (0: reject right away). */
  maxWaitMs: number;
}

/**
 * Outbound rate limit as a token bucket: up to `limit` calls at once, refilled at
 * `limit / interval`. A call that would have to wait at most `maxWait` reserves its token and
 * waits; one that would wait longer is rejected with RateLimitedError (and its Retry-After).
 */
export class RateLimiterState {
  private tokens: number;
  private updated: number;
  private readonly perMs: number;

  constructor(
    readonly name: string,
    readonly config: RateLimitConfig,
    private readonly now: () => number,
    private readonly onReject: (error: RateLimitedError) => void,
  ) {
    this.tokens = config.limit;
    this.updated = now();
    this.perMs = config.limit / config.intervalMs;
  }

  private refill(): void {
    const now = this.now();
    this.tokens = Math.min(this.config.limit, this.tokens + (now - this.updated) * this.perMs);
    this.updated = now;
  }

  /** Calls available right now (may be fractional while refilling, negative while reserved). */
  available(): number {
    this.refill();
    return this.tokens;
  }

  /** Gives back a call that was taken but never made. */
  refund(): void {
    this.refill();
    this.tokens = Math.min(this.config.limit, this.tokens + 1);
  }

  /** Takes a call: synchronously when one is available, else after waiting its turn. */
  acquire(signal: AbortSignal | undefined, source: string | undefined): Promise<void> | undefined {
    this.refill();
    if (this.tokens >= 1) {
      this.tokens -= 1;
      return undefined;
    }
    const waitMs = Math.ceil((1 - this.tokens) / this.perMs);
    if (waitMs > this.config.maxWaitMs) {
      const error = new RateLimitedError(this.name, waitMs, source);
      this.onReject(error);
      throw error;
    }
    if (signal?.aborted) return Promise.reject(signal.reason);
    this.tokens -= 1; // reserved: later callers wait behind this one
    return new Promise<void>((resolve, reject) => {
      const onAbort = () => {
        clearTimeout(timer);
        this.tokens += 1; // give the reservation back
        reject(signal!.reason);
      };
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      }, waitMs);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }
}
