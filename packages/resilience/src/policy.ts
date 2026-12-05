import type {
  BreakerAdmission,
  BreakerConfig,
  BreakerOutcome,
  BreakerTransition,
  CircuitBreakerStats,
  CircuitBreakerStore,
  CircuitState,
} from './breaker';
import { CircuitOpenError, isClientError, ResilienceError, TimeoutError } from './errors';
import type { BulkheadState, RateLimiterState } from './limits';
import type { ResolvedRetry } from './options';

// ---------------------------------------------------------------------- events

type Base = { policy: string; source: string | undefined };

/** Everything a policy reports: to `service.onEvent()`, the logger and the EventEmitter. */
export type ResilienceEvent =
  | (Base & {
      type: 'retry';
      /** The attempt that failed (1-based). */
      attempt: number;
      /** Wait before the next attempt. */
      delayMs: number;
      /** What failed (undefined when `retryOnResult` asked for the retry). */
      error: unknown;
    })
  | (Base & { type: 'timeout'; timeoutMs: number; attempt: number })
  | (Base & {
      type: 'circuit-open' | 'circuit-half-open' | 'circuit-closed';
      from: CircuitState;
      to: CircuitState;
    })
  | (Base & { type: 'circuit-rejected'; retryAfterMs: number })
  | (Base & {
      type: 'bulkhead-rejected';
      reason: 'full' | 'queue-timeout';
      active: number;
      queued: number;
    })
  | (Base & { type: 'rate-limited'; retryAfterMs: number })
  | (Base & { type: 'fallback'; error: unknown });

export type ResilienceEventType = ResilienceEvent['type'];

export interface Hooks {
  emit(event: ResilienceEvent): void;
  now(): number;
}

// ------------------------------------------------------------- attempt context

/** What a resilient call's current attempt gets: its signal and number. */
export interface AttemptContext {
  /**
   * Aborted when this attempt times out (with the TimeoutError as its reason), or when the
   * caller's own signal aborts (the request's, the job's, or one passed as the last argument).
   */
  readonly signal: AbortSignal;
  /** 1 for the first attempt. */
  readonly attempt: number;
  readonly source: string | undefined;
}

let active: AttemptContext | undefined;

/**
 * The current attempt of the resilient method (or `execute()` callback) that is running. Call
 * it synchronously at the top of the method, before any `await`, like `inject()` in a
 * constructor: bunavel doesn't use AsyncLocalStorage, so there is no attempt after an await.
 *
 *   @Retry() @Timeout('2s')
 *   async rates(currency: string) {
 *     const { signal, attempt } = currentAttempt();
 *     return (await fetch(`${this.base}/${currency}`, { signal })).json();
 *   }
 */
export function currentAttempt(): AttemptContext {
  if (!active) {
    throw new Error(
      'currentAttempt() was called outside a resilient call. Call it synchronously at the start ' +
        'of a method with a resilience decorator (or of an execute() callback), before any await.',
    );
  }
  return active;
}

/** A signal that never aborts: the attempt signal when the caller gave none and there's no timeout. */
const NEVER = new AbortController().signal;

/** @internal Runs `fn` with `ctx` as the current attempt (synchronously). */
export function invoke<T>(fn: (ctx: AttemptContext) => T | PromiseLike<T>, ctx: AttemptContext) {
  const prev = active;
  active = ctx;
  try {
    return fn(ctx);
  } finally {
    active = prev;
  }
}

// ---------------------------------------------------------------------- breaker

/** A circuit breaker, shared by every policy and decorator that names it. */
export interface CircuitBreaker {
  readonly name: string;
  readonly config: Readonly<BreakerConfig>;
  /** The state this process last saw (exact with the in-memory store). */
  readonly state: CircuitState;
  stats(): Promise<CircuitBreakerStats>;
  /** Open it now (e.g. in tests, or from a health check), for `openDuration`. */
  trip(): Promise<void>;
  /** Close it now and clear its window. */
  reset(): Promise<void>;
}

const TRANSITION_EVENT = {
  open: 'circuit-open',
  'half-open': 'circuit-half-open',
  closed: 'circuit-closed',
} as const;

const isPromise = <T>(v: T | Promise<T>): v is Promise<T> => v instanceof Promise;

export class BreakerImpl implements CircuitBreaker {
  private last: CircuitState = 'closed';

  constructor(
    readonly name: string,
    readonly config: Readonly<BreakerConfig>,
    private readonly store: CircuitBreakerStore,
    private readonly hooks: Hooks,
  ) {}

  get state(): CircuitState {
    return this.last;
  }

  private transition(t: BreakerTransition | undefined, source: string | undefined): void {
    if (!t) return;
    this.last = t.to;
    this.hooks.emit({
      type: TRANSITION_EVENT[t.to],
      policy: this.name,
      source,
      from: t.from,
      to: t.to,
    });
  }

  /** @internal Admit a call, or throw CircuitOpenError. */
  admit(
    source: string | undefined,
  ): (BreakerAdmission & { ok: true }) | Promise<BreakerAdmission & { ok: true }> {
    const out = this.store.acquire(this.name, this.config, this.hooks.now());
    return isPromise(out) ? out.then((a) => this.admitted(a, source)) : this.admitted(out, source);
  }

  private admitted(
    a: BreakerAdmission,
    source: string | undefined,
  ): BreakerAdmission & { ok: true } {
    this.transition(a.transition, source);
    if (a.ok) {
      if (!a.transition) this.last = a.probe ? 'half-open' : 'closed';
      return a;
    }
    this.last = a.state;
    this.hooks.emit({
      type: 'circuit-rejected',
      policy: this.name,
      source,
      retryAfterMs: a.retryAfterMs,
    });
    throw new CircuitOpenError(this.name, a.retryAfterMs, a.state, source);
  }

  /** @internal */
  record(
    admission: { probe: boolean; generation: number },
    outcome: BreakerOutcome,
    source: string | undefined,
  ): void | Promise<void> {
    const out = this.store.record(this.name, this.config, outcome, admission, this.hooks.now());
    if (isPromise(out)) return out.then((t) => this.transition(t, source));
    this.transition(out, source);
  }

  async stats(): Promise<CircuitBreakerStats> {
    const s = await this.store.stats(this.name, this.config, this.hooks.now());
    this.last = s.state;
    return s;
  }

  async trip(): Promise<void> {
    this.transition(
      await this.store.force(this.name, this.config, 'open', this.hooks.now()),
      undefined,
    );
  }

  async reset(): Promise<void> {
    this.transition(
      await this.store.force(this.name, this.config, 'closed', this.hooks.now()),
      undefined,
    );
  }
}

// ----------------------------------------------------------------------- stages

/** The resolved stages of one call site. Outermost first: retry → breaker → rate limit → bulkhead → timeout. */
export interface Stages {
  /** Names the policy in events and TimeoutErrors (preset name, `Class.method`, create() name). */
  label: string;
  retry: ResolvedRetry | undefined;
  breaker: BreakerImpl | undefined;
  recordIf: ((error: unknown) => boolean) | undefined;
  rateLimiter: RateLimiterState | undefined;
  bulkhead: BulkheadState | undefined;
  timeoutMs: number | undefined;
}

export const hasStages = (s: Stages) =>
  s.retry !== undefined ||
  s.breaker !== undefined ||
  s.rateLimiter !== undefined ||
  s.bulkhead !== undefined ||
  s.timeoutMs !== undefined;

/** Another policy refused the call: it never ran, so it's neither retried nor recorded. */
const isRejection = (e: unknown) => e instanceof ResilienceError && !(e instanceof TimeoutError);

function shouldRetry(
  error: unknown,
  attempt: number,
  retry: ResolvedRetry,
  parent: AbortSignal | undefined,
): boolean {
  if (parent?.aborted || isRejection(error)) return false;
  return retry.retryIf ? retry.retryIf(error, attempt) : !isClientError(error);
}

function outcomeOf(
  error: unknown,
  recordIf: Stages['recordIf'],
  parent: AbortSignal | undefined,
): BreakerOutcome {
  if (parent?.aborted || isRejection(error)) return 'ignored';
  if (recordIf) {
    // A throwing recordIf counts the call as failed: the outcome must still be recorded, or a
    // half-open breaker would wait for this probe forever.
    try {
      return recordIf(error) ? 'failure' : 'ignored';
    } catch {
      return 'failure';
    }
  }
  return isClientError(error) ? 'ignored' : 'failure';
}

/** Waits `ms`, or rejects with the signal's reason when it aborts first. */
export function sleep(ms: number, signal: AbortSignal | undefined): Promise<void> {
  if (signal?.aborted) return Promise.reject(signal.reason);
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal!.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

type Fn<T> = (ctx: AttemptContext) => T | PromiseLike<T>;

/**
 * Runs `fn` through the stages. Each attempt passes the breaker (so every attempt is recorded,
 * and an open breaker stops the retries), takes a rate-limit token and a bulkhead slot (not
 * held during backoff), and runs under its own timeout.
 */
export async function runStages<T>(
  s: Stages,
  hooks: Hooks,
  fn: Fn<T>,
  parent: AbortSignal | undefined,
  source: string | undefined,
  /** Checked before each retry: false ends the call with the error at hand (e.g. a consumed body). */
  canRetry?: () => boolean,
): Promise<T> {
  const retry = s.retry;
  if (!retry || retry.attempts === 1) return attemptOnce(s, hooks, fn, 1, parent, source);
  for (let attempt = 1; ; attempt++) {
    let result: T;
    try {
      result = await attemptOnce(s, hooks, fn, attempt, parent, source);
    } catch (error) {
      if (
        attempt >= retry.attempts ||
        !shouldRetry(error, attempt, retry, parent) ||
        (canRetry !== undefined && !canRetry())
      )
        throw error;
      await backoff(s, hooks, retry, attempt, error, parent, source);
      continue;
    }
    if (
      retry.retryOnResult !== undefined &&
      attempt < retry.attempts &&
      retry.retryOnResult(result, attempt) &&
      (canRetry === undefined || canRetry())
    ) {
      await backoff(s, hooks, retry, attempt, undefined, parent, source);
      continue;
    }
    return result;
  }
}

function backoff(
  s: Stages,
  hooks: Hooks,
  retry: ResolvedRetry,
  attempt: number,
  error: unknown,
  parent: AbortSignal | undefined,
  source: string | undefined,
): Promise<void> {
  const delayMs = retry.delay(attempt, error);
  hooks.emit({ type: 'retry', policy: s.label, source, attempt, delayMs, error });
  return sleep(delayMs, parent);
}

type Out<T> = T | PromiseLike<T>;

/** One attempt. Stages it doesn't use add no async frame (callers await the result). */
function attemptOnce<T>(
  s: Stages,
  hooks: Hooks,
  fn: Fn<T>,
  attempt: number,
  parent: AbortSignal | undefined,
  source: string | undefined,
): Out<T> {
  if (parent?.aborted) throw parent.reason;
  if (!s.breaker) return limited(s, hooks, fn, attempt, parent, source);
  return guarded(s, s.breaker, hooks, fn, attempt, parent, source);
}

async function guarded<T>(
  s: Stages,
  breaker: BreakerImpl,
  hooks: Hooks,
  fn: Fn<T>,
  attempt: number,
  parent: AbortSignal | undefined,
  source: string | undefined,
): Promise<T> {
  const admitted = breaker.admit(source);
  const admission = isPromise(admitted) ? await admitted : admitted;
  let result: T;
  try {
    result = await limited(s, hooks, fn, attempt, parent, source);
  } catch (error) {
    const r = breaker.record(admission, outcomeOf(error, s.recordIf, parent), source);
    if (r) await r;
    throw error;
  }
  const r = breaker.record(admission, 'success', source);
  if (r) await r;
  return result;
}

function limited<T>(
  s: Stages,
  hooks: Hooks,
  fn: Fn<T>,
  attempt: number,
  parent: AbortSignal | undefined,
  source: string | undefined,
): Out<T> {
  if (!s.rateLimiter && !s.bulkhead) return timed(s, hooks, fn, attempt, parent, source);
  return limitedAsync(s, hooks, fn, attempt, parent, source);
}

async function limitedAsync<T>(
  s: Stages,
  hooks: Hooks,
  fn: Fn<T>,
  attempt: number,
  parent: AbortSignal | undefined,
  source: string | undefined,
): Promise<T> {
  const bulkhead = s.bulkhead;
  const limiter = s.rateLimiter;
  if (limiter) {
    // A bulkhead that would refuse the call right away does so before a token is spent.
    if (bulkhead?.isFull()) bulkhead.acquire(parent, source);
    const wait = limiter.acquire(parent, source);
    if (wait) await wait;
  }
  if (!bulkhead) return timed(s, hooks, fn, attempt, parent, source);
  let wait: Promise<void> | undefined;
  try {
    wait = bulkhead.acquire(parent, source);
    if (wait) await wait;
  } catch (error) {
    // Refused (it filled up while this call waited for its token, or the wait timed out or was
    // aborted): the call never went out, so its token goes back.
    limiter?.refund();
    throw error;
  }
  try {
    return await timed(s, hooks, fn, attempt, parent, source);
  } finally {
    bulkhead.release();
  }
}

function timed<T>(
  s: Stages,
  hooks: Hooks,
  fn: Fn<T>,
  attempt: number,
  parent: AbortSignal | undefined,
  source: string | undefined,
): Out<T> {
  const ms = s.timeoutMs;
  if (ms === undefined) return invoke(fn, { signal: parent ?? NEVER, attempt, source });
  // The signal is built on first read: most calls finish in time and never look at it, and an
  // AbortController (plus AbortSignal.any) is most of a timeout's cost.
  let controller: AbortController | undefined;
  let signal: AbortSignal | undefined;
  const ctx: AttemptContext = {
    get signal() {
      if (!signal) {
        controller = new AbortController();
        signal = parent ? AbortSignal.any([parent, controller.signal]) : controller.signal;
      }
      return signal;
    },
    attempt,
    source,
  };
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      const error = new TimeoutError(ms, s.label, source);
      hooks.emit({ type: 'timeout', policy: s.label, source, timeoutMs: ms, attempt });
      // Read later (after an await), the signal is already aborted with this error.
      if (!signal) signal = AbortSignal.abort(error);
      else controller!.abort(error);
      reject(error);
    }, ms);
    let out: T | PromiseLike<T>;
    try {
      out = invoke(fn, ctx);
    } catch (error) {
      clearTimeout(timer);
      reject(error);
      return;
    }
    Promise.resolve(out).then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}
