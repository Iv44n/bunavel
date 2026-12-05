import type { BreakerConfig, CircuitBreakerStore } from './breaker';
import { toMs, toTimerMs, type Duration } from './duration';
import type { BulkheadConfig, RateLimitConfig } from './limits';

export type Jitter = 'full' | 'equal' | 'none';

export interface BackoffOptions {
  /** Wait before the second attempt. Default `'200ms'`. */
  delay?: Duration;
  /** Each wait is the previous one times `factor`. Default 2. */
  factor?: number;
  /** Cap on one wait. Default `'30s'`. */
  maxDelay?: Duration;
  /** Default `'full'` (a random wait up to the computed one), or `'none'` when `factor` is 1. */
  jitter?: Jitter;
}

/** The wait after `attempt` (1-based) failed with `error`. */
export type BackoffFunction = (attempt: number, error: unknown) => Duration;

export interface RetryOptions {
  /** Attempts in all, the first included. Default 3. */
  attempts?: number;
  backoff?: BackoffOptions | BackoffFunction;
  /**
   * Whether to retry after `attempt` failed with `error`. Default: every error except client
   * errors (4xx other than 408 and 429). Rejections by other policies (open breaker, full
   * bulkhead, rate limit) and aborts by the caller are never retried.
   */
  retryIf?: (error: unknown, attempt: number) => boolean;
  /**
   * On HTTP routes, retries only run for GET, HEAD and OPTIONS; `true` opts a route with
   * another method in (it must be safe to run twice). Ignored outside HTTP.
   */
  idempotent?: boolean;
}

export interface PolicyRetryOptions<T = unknown> extends RetryOptions {
  /** Retry when a call *returns* this (e.g. a 503 Response). Policies and presets only. */
  retryOnResult?: (result: T, attempt: number) => boolean;
}

export type SlidingWindow = { type: 'count'; size: number } | { type: 'time'; size: Duration };

export interface CircuitBreakerOptions {
  /** Breakers with the same name share state. Default: the preset's name, else `Class.method`. */
  name?: string;
  /** Failure percentage (0-100] that opens the breaker. Default 50. */
  failureRateThreshold?: number;
  /** Calls the window needs before the rate counts. Default 10. */
  minimumCalls?: number;
  /** Default the last 20 calls: `{ type: 'count', size: 20 }`, or `{ type: 'time', size: '30s' }`. */
  slidingWindow?: SlidingWindow;
  /** How long it stays open before letting a probe through. Default `'30s'`. */
  openDuration?: Duration;
  /** Probes allowed while half-open; that many successes close it. Default 1. */
  halfOpenMaxCalls?: number;
  /**
   * Whether an error counts as a failure. Default: every error except client errors (4xx other
   * than 408 and 429). Timeouts count; other policies' rejections and caller aborts never do.
   */
  recordIf?: (error: unknown) => boolean;
}

export interface BulkheadOptions {
  /** Bulkheads with the same name share their slots. Default: the preset's name, else `Class.method`. */
  name?: string;
  /** Calls running at once. Default 10. */
  maxConcurrent?: number;
  /** Calls waiting for a slot. Default 0 (reject right away). */
  maxQueue?: number;
  /** Longest wait in the queue. Default: no limit. */
  queueTimeout?: Duration;
}

export interface RateLimitOptions {
  /** Limiters with the same name share their budget. Default: the preset's name. */
  name?: string;
  /** Calls per `interval`. */
  limit: number;
  interval: Duration;
  /** Longest a call may wait for its turn. Default 0 (reject right away). */
  maxWait?: Duration;
}

/** A set of stages: what a preset, `create()` or the decorators describe. `false` turns one off. */
export interface PolicyOptions {
  retry?: PolicyRetryOptions | false;
  /** Per attempt. */
  timeout?: Duration | false;
  circuitBreaker?: CircuitBreakerOptions | false;
  bulkhead?: BulkheadOptions | false;
  /** Calls to a dependency per interval (preset, `create()` and class-level @Resilience only). */
  outboundRateLimit?: RateLimitOptions | false;
}

/** Field defaults for stages a decorator or preset enables. Defaults never enable a stage. */
export interface ResilienceDefaults {
  retry?: Omit<PolicyRetryOptions, 'idempotent'>;
  timeout?: Duration;
  circuitBreaker?: Omit<CircuitBreakerOptions, 'name'>;
  bulkhead?: Omit<BulkheadOptions, 'name'>;
  outboundRateLimit?: Partial<Omit<RateLimitOptions, 'name'>>;
}

export interface ResilienceLogger {
  log(message: string): void;
  warn(message: string): void;
}

export interface ResilienceModuleOptions {
  defaults?: ResilienceDefaults;
  /** Named stage sets for `@Resilience(name)` and `service.preset(name)`. */
  presets?: Record<string, PolicyOptions>;
  /** Map resilience errors to 504/503 responses. Default true. */
  mapErrors?: boolean;
  /** Default true: `inject(ResilienceService)` and the decorators' presets work in every module. */
  isGlobal?: boolean;
  /**
   * Logs breaker transitions (open as a warning). Default: the console. `false` silences it;
   * every event still reaches `service.onEvent()` and the EventEmitter.
   */
  logger?: ResilienceLogger | false;
  /**
   * Emit every event on `@bunavel/events`' EventEmitter as `resilience.<type>`
   * (`resilience.circuit-open`, ...) when EventsModule is in the app. Default true.
   */
  events?: boolean;
  /** Where breaker state lives. Default: in this process (`MemoryCircuitBreakerStore`). */
  store?: CircuitBreakerStore;
}

// ------------------------------------------------------------------ normalized

export interface ResolvedRetry {
  attempts: number;
  /** ms to wait after `attempt` failed. */
  delay: (attempt: number, error: unknown) => number;
  retryIf: ((error: unknown, attempt: number) => boolean) | undefined;
  retryOnResult: ((result: unknown, attempt: number) => boolean) | undefined;
  idempotent: boolean;
}

export interface ResolvedBreaker {
  name: string;
  config: BreakerConfig;
  recordIf: ((error: unknown) => boolean) | undefined;
}

export interface ResolvedBulkhead {
  name: string;
  config: BulkheadConfig;
}

export interface ResolvedRateLimit {
  name: string;
  config: RateLimitConfig;
}

const isInt = (v: unknown, min: number): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= min;

function intOption(value: unknown, fallback: number, min: number, what: string): number {
  const v = value ?? fallback;
  if (!isInt(v, min))
    throw new RangeError(`${what} must be an integer >= ${min}, got ${String(v)}`);
  return v;
}

function fnOption<F>(value: unknown, what: string): F | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'function') throw new TypeError(`${what} must be a function`);
  return value as F;
}

function checkObject(value: unknown, what: string): void {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    throw new TypeError(`${what} must be an object or false`);
}

export function resolveRetry(
  input: PolicyRetryOptions,
  defaults: ResilienceDefaults['retry'] = {},
  what = 'retry',
): ResolvedRetry {
  checkObject(input, what);
  const attempts = intOption(input.attempts ?? defaults.attempts, 3, 1, `${what}.attempts`);
  const backoff = input.backoff ?? defaults.backoff ?? {};
  let delay: ResolvedRetry['delay'];
  if (typeof backoff === 'function') {
    delay = (attempt, error) => toTimerMs(backoff(attempt, error), `${what}.backoff()`);
  } else {
    checkObject(backoff, `${what}.backoff`);
    const d = defaults.backoff && typeof defaults.backoff === 'object' ? defaults.backoff : {};
    const base = toTimerMs(backoff.delay ?? d.delay ?? 200, `${what}.backoff.delay`);
    const factor = backoff.factor ?? d.factor ?? 2;
    if (typeof factor !== 'number' || !Number.isFinite(factor) || factor < 1)
      throw new RangeError(`${what}.backoff.factor must be a number >= 1, got ${String(factor)}`);
    const max = toTimerMs(backoff.maxDelay ?? d.maxDelay ?? 30_000, `${what}.backoff.maxDelay`);
    const jitter = backoff.jitter ?? d.jitter ?? (factor === 1 ? 'none' : 'full');
    if (jitter !== 'full' && jitter !== 'equal' && jitter !== 'none')
      throw new TypeError(`${what}.backoff.jitter must be 'full', 'equal' or 'none'`);
    delay = (attempt) => {
      const ms = Math.min(max, base * factor ** (attempt - 1));
      if (jitter === 'full') return Math.random() * ms;
      if (jitter === 'equal') return ms / 2 + Math.random() * (ms / 2);
      return ms;
    };
  }
  return {
    attempts,
    delay,
    retryIf: fnOption(input.retryIf ?? defaults.retryIf, `${what}.retryIf`),
    retryOnResult: fnOption(input.retryOnResult ?? defaults.retryOnResult, `${what}.retryOnResult`),
    idempotent: input.idempotent === true,
  };
}

export function resolveTimeout(input: unknown, what = 'timeout'): number {
  const ms = toTimerMs(input, what);
  if (ms === 0) throw new RangeError(`${what} must be greater than 0 (use false to turn it off)`);
  return ms;
}

export function resolveBreaker(
  input: CircuitBreakerOptions,
  defaults: ResilienceDefaults['circuitBreaker'] = {},
  name: string,
  what = 'circuitBreaker',
  /** At decoration time the module defaults aren't known: only check what the input sets. */
  explicitOnly = false,
): ResolvedBreaker {
  checkObject(input, what);
  const threshold = input.failureRateThreshold ?? defaults.failureRateThreshold ?? 50;
  if (typeof threshold !== 'number' || !(threshold > 0 && threshold <= 100))
    throw new RangeError(`${what}.failureRateThreshold must be in (0, 100], got ${threshold}`);
  const w = input.slidingWindow ?? defaults.slidingWindow ?? { type: 'count', size: 20 };
  let window: BreakerConfig['window'];
  if (w.type === 'count')
    window = { type: 'count', size: intOption(w.size, 20, 1, `${what}.slidingWindow.size`) };
  else if (w.type === 'time') {
    const sizeMs = toMs(w.size, `${what}.slidingWindow.size`);
    if (sizeMs <= 0) throw new RangeError(`${what}.slidingWindow.size must be > 0`);
    window = { type: 'time', sizeMs };
  } else throw new TypeError(`${what}.slidingWindow.type must be 'count' or 'time'`);
  const minimumCalls = intOption(
    input.minimumCalls ?? defaults.minimumCalls,
    10,
    1,
    `${what}.minimumCalls`,
  );
  // A count window holds at most `size` calls: with fewer than minimumCalls it could never open.
  if (
    window.type === 'count' &&
    window.size < minimumCalls &&
    (!explicitOnly || (input.slidingWindow !== undefined && input.minimumCalls !== undefined))
  ) {
    throw new RangeError(
      `${what}: a count window of ${window.size} calls never reaches minimumCalls ${minimumCalls}, ` +
        'so the breaker could never open; make slidingWindow.size >= minimumCalls',
    );
  }
  return {
    name: input.name ?? name,
    config: {
      failureRateThreshold: threshold,
      minimumCalls,
      window,
      openDurationMs: toMs(
        input.openDuration ?? defaults.openDuration ?? 30_000,
        `${what}.openDuration`,
      ),
      halfOpenMaxCalls: intOption(
        input.halfOpenMaxCalls ?? defaults.halfOpenMaxCalls,
        1,
        1,
        `${what}.halfOpenMaxCalls`,
      ),
    },
    recordIf: fnOption(input.recordIf ?? defaults.recordIf, `${what}.recordIf`),
  };
}

export function resolveBulkhead(
  input: BulkheadOptions,
  defaults: ResilienceDefaults['bulkhead'] = {},
  name: string,
  what = 'bulkhead',
): ResolvedBulkhead {
  checkObject(input, what);
  const timeout = input.queueTimeout ?? defaults.queueTimeout;
  return {
    name: input.name ?? name,
    config: {
      maxConcurrent: intOption(
        input.maxConcurrent ?? defaults.maxConcurrent,
        10,
        1,
        `${what}.maxConcurrent`,
      ),
      maxQueue: intOption(input.maxQueue ?? defaults.maxQueue, 0, 0, `${what}.maxQueue`),
      queueTimeoutMs:
        timeout === undefined ? undefined : toTimerMs(timeout, `${what}.queueTimeout`),
    },
  };
}

export function resolveRateLimit(
  input: RateLimitOptions,
  defaults: ResilienceDefaults['outboundRateLimit'] = {},
  name: string,
  what = 'outboundRateLimit',
): ResolvedRateLimit {
  checkObject(input, what);
  const intervalMs = toMs(input.interval ?? defaults.interval, `${what}.interval`);
  if (intervalMs <= 0) throw new RangeError(`${what}.interval must be > 0`);
  return {
    name: input.name ?? name,
    config: {
      limit: intOption(input.limit ?? defaults.limit, Number.NaN, 1, `${what}.limit`),
      intervalMs,
      maxWaitMs: toTimerMs(input.maxWait ?? defaults.maxWait ?? 0, `${what}.maxWait`),
    },
  };
}

/** Checks every stage of a preset (or create() options) eagerly, so bad config fails at boot. */
export function checkPolicyOptions(
  options: PolicyOptions,
  defaults: ResilienceDefaults,
  what: string,
): void {
  checkObject(options, what);
  const known = new Set(['retry', 'timeout', 'circuitBreaker', 'bulkhead', 'outboundRateLimit']);
  for (const key of Object.keys(options)) {
    if (!known.has(key))
      throw new TypeError(
        `${what}: unknown stage '${key}' (expected retry, timeout, circuitBreaker, bulkhead or outboundRateLimit)`,
      );
  }
  if (options.retry) resolveRetry(options.retry, defaults.retry, `${what}.retry`);
  if (options.timeout !== undefined && options.timeout !== false)
    resolveTimeout(options.timeout, `${what}.timeout`);
  if (options.circuitBreaker)
    resolveBreaker(options.circuitBreaker, defaults.circuitBreaker, 'x', `${what}.circuitBreaker`);
  if (options.bulkhead)
    resolveBulkhead(options.bulkhead, defaults.bulkhead, 'x', `${what}.bulkhead`);
  if (options.outboundRateLimit)
    resolveRateLimit(
      options.outboundRateLimit,
      defaults.outboundRateLimit,
      'x',
      `${what}.outboundRateLimit`,
    );
}
