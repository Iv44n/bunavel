import type { AttemptContext } from './interfaces/attempt-context.interface';

/** Milliseconds, or a string with a unit: `'200ms'`, `'1.5s'`, `'30s'`, `'5m'`, `'1h'`. */
export type Duration = number | `${number}ms` | `${number}s` | `${number}m` | `${number}h`;

export type Jitter = 'full' | 'equal' | 'none';

/** The wait after `attempt` (1-based) failed with `error`. */
export type BackoffFunction = (attempt: number, error: unknown) => Duration;

export type SlidingWindow = { type: 'count'; size: number } | { type: 'time'; size: Duration };

export type CircuitState = 'closed' | 'open' | 'half-open';

export type Awaitable<T> = T | Promise<T>;

export type BreakerTransition = { from: CircuitState; to: CircuitState };

/** The answer to "may this call go through?". */
export type BreakerAdmission =
  | {
      ok: true;
      /** A half-open probe: its outcome decides whether the breaker closes. */
      probe: boolean;
      /** Opaque to the caller: hand it back to record(). */
      generation: number;
      transition?: BreakerTransition;
    }
  | {
      ok: false;
      state: 'open' | 'half-open';
      retryAfterMs: number;
      transition?: BreakerTransition;
    };

export type BreakerOutcome = 'success' | 'failure' | 'ignored';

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

export type Fn<T> = (ctx: AttemptContext) => T | PromiseLike<T>;

export type Out<T> = T | PromiseLike<T>;

/** @internal Default names of a call site's stateful stages. */
export type StageNames = { circuitBreaker: string; bulkhead: string; outboundRateLimit: string };

export type Listener = (event: ResilienceEvent) => void;

/** The minimal EventEmitter surface used, so @bunavel/events stays optional. */
export type Emitter = { emit(event: string, payload: unknown): unknown };

export type FallbackFn = (this: unknown, error: unknown, ...args: never[]) => unknown;

export type Kind = 'http' | 'ws' | 'queue' | 'method';

export type AsyncMethod<This, A extends unknown[], R> = (this: This, ...args: A) => PromiseLike<R>;
