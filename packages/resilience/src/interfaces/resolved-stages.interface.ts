import type { BulkheadConfig } from './bulkhead.interface';
import type { BreakerConfig } from './circuit-breaker-store.interface';
import type { RateLimitConfig } from './outbound-rate-limiter.interface';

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
