import type { BackoffFunction, Duration, Jitter } from '../resilience.types';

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
