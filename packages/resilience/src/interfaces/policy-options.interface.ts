import type { Duration } from '../resilience.types';
import type { BulkheadOptions } from './bulkhead-options.interface';
import type { CircuitBreakerOptions } from './circuit-breaker-options.interface';
import type { RateLimitOptions } from './rate-limit-options.interface';
import type { PolicyRetryOptions } from './retry-options.interface';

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
