import type { BackoffFunction, BackoffOptions } from '@bunavel/resilience';
import type { HttpClientError } from '../errors/http-client.error';
import type { Duration, HttpMethod } from '../http-client.types';

export interface HttpRetryOptions {
  /** Attempts in all, the first included. Default 3. */
  attempts?: number;
  /**
   * The wait between attempts: exponential with full jitter from `'200ms'` up to `'30s'` by
   * default. A `Retry-After` header on the failed response takes its place.
   */
  backoff?: BackoffOptions | BackoffFunction;
  /**
   * Methods retried. Default: the idempotent ones (GET, HEAD, OPTIONS, PUT, DELETE, TRACE). A
   * request can opt in on its own with `idempotent: true`.
   */
  methods?: readonly HttpMethod[];
  /** Statuses retried. Default 408, 429, 500, 502, 503 and 504. */
  statuses?: readonly number[];
  /**
   * Whether to retry after `attempt` failed with `error`, in place of the status and error
   * checks (methods are still checked). Default: timeouts, network errors and `statuses`.
   */
  retryIf?: (error: HttpClientError, attempt: number) => boolean;
  /**
   * Longest `Retry-After` to wait for. A response asking for longer is not retried: its error
   * is thrown (or its response returned). Default `'60s'`.
   */
  maxRetryAfter?: Duration;
}

/**
 * Retries: `false` (default, one attempt), `true` (3 attempts with the defaults), a number of
 * attempts, or options.
 */
export type HttpRetry = boolean | number | HttpRetryOptions;
