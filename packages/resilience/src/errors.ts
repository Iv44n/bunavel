import {
  GatewayTimeoutException,
  HttpException,
  ServiceUnavailableException,
  type ErrorMapper,
} from '@bunavel/http';

export type ResilienceErrorCode = 'TIMEOUT' | 'CIRCUIT_OPEN' | 'BULKHEAD_FULL' | 'RATE_LIMITED';

/** Base of every error a policy throws on its own (not the errors of the code it wraps). */
export abstract class ResilienceError extends Error {
  abstract readonly code: ResilienceErrorCode;

  constructor(
    message: string,
    /** Name of the breaker, bulkhead or rate limiter, or the policy's label for timeouts. */
    readonly policy: string,
    /** The call that failed: `Class.method` for decorators, `execute()`'s `source` otherwise. */
    readonly source: string | undefined,
  ) {
    super(message);
    this.name = new.target.name;
  }
}

/** An attempt took longer than its timeout; its AbortSignal was aborted with this error. */
export class TimeoutError extends ResilienceError {
  readonly code = 'TIMEOUT';

  constructor(
    readonly timeoutMs: number,
    policy: string,
    source?: string,
  ) {
    super(`${source ?? policy} timed out after ${timeoutMs} ms`, policy, source);
  }
}

/** The circuit breaker is open (or half-open with its probes taken): the call was not made. */
export class CircuitOpenError extends ResilienceError {
  readonly code = 'CIRCUIT_OPEN';

  constructor(
    policy: string,
    /** ms until the breaker lets a probe through (0 while half-open). */
    readonly retryAfterMs: number,
    readonly state: 'open' | 'half-open',
    source?: string,
  ) {
    super(`Circuit breaker "${policy}" is ${state}`, policy, source);
  }
}

/** The bulkhead had no free slot and no room in its queue, or the wait timed out. */
export class BulkheadFullError extends ResilienceError {
  readonly code = 'BULKHEAD_FULL';

  constructor(
    policy: string,
    readonly reason: 'full' | 'queue-timeout',
    readonly active: number,
    readonly queued: number,
    source?: string,
  ) {
    super(
      reason === 'full'
        ? `Bulkhead "${policy}" is full (${active} running, ${queued} queued)`
        : `Timed out waiting in bulkhead "${policy}"`,
      policy,
      source,
    );
  }
}

/** An outbound rate limit had no call left within `maxWait`: the call was not made. */
export class RateLimitedError extends ResilienceError {
  readonly code = 'RATE_LIMITED';

  constructor(
    policy: string,
    /** ms until the limiter has a call available. */
    readonly retryAfterMs: number,
    source?: string,
  ) {
    super(`Outbound rate limit "${policy}" exceeded`, policy, source);
  }
}

/** Retry-After in whole seconds, at least 1 (the throttler's convention). */
export const retryAfterSeconds = (ms: number) => String(Math.max(1, Math.ceil(ms / 1000)));

/**
 * Maps resilience errors to HTTP responses. Registered for you by `ResilienceModule` (unless
 * `mapErrors: false`); also usable directly with `app.mapErrors(resilienceErrors())`.
 *
 * | Error               | Status | Headers       |
 * | ------------------- | ------ | ------------- |
 * | `TimeoutError`      | 504    |               |
 * | `CircuitOpenError`  | 503    | `Retry-After` |
 * | `BulkheadFullError` | 503    |               |
 * | `RateLimitedError`  | 503    | `Retry-After` |
 */
export function resilienceErrors(): ErrorMapper {
  return (error) => toHttpException(error);
}

export function toHttpException(error: unknown): HttpException | undefined {
  if (!(error instanceof ResilienceError)) return undefined;
  const options = { cause: error };
  switch (error.code) {
    case 'TIMEOUT':
      return new GatewayTimeoutException({ message: 'Gateway Timeout', code: error.code }, options);
    case 'BULKHEAD_FULL':
      return new ServiceUnavailableException(
        { message: 'Service Unavailable', code: error.code },
        options,
      );
    case 'CIRCUIT_OPEN':
    case 'RATE_LIMITED':
      return new ServiceUnavailableException(
        { message: 'Service Unavailable', code: error.code },
        {
          ...options,
          headers: {
            'retry-after': retryAfterSeconds((error as CircuitOpenError).retryAfterMs),
          },
        },
      );
  }
}

/**
 * HTTP status carried by an error (`status` or `statusCode`, as HttpException and most HTTP
 * clients set), if any.
 */
export function statusOf(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const e = error as { status?: unknown; statusCode?: unknown };
  const s = typeof e.status === 'number' ? e.status : e.statusCode;
  return typeof s === 'number' && Number.isInteger(s) ? s : undefined;
}

/**
 * A client error (4xx) means the request itself is wrong: retrying or blaming the dependency
 * won't help. 408 and 429 are the exception: they are pushback, so they count.
 */
export function isClientError(error: unknown): boolean {
  const s = statusOf(error);
  return s !== undefined && s >= 400 && s < 500 && s !== 408 && s !== 429;
}
