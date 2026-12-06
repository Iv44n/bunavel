import type { Duration, FallbackFn } from '../resilience.types';
import type { BulkheadOptions } from './bulkhead-options.interface';
import type { CircuitBreakerOptions } from './circuit-breaker-options.interface';
import type { FallbackOptions } from './fallback-options.interface';
import type { RetryOptions } from './retry-options.interface';

/** What the decorators on one method (or one class) ask for. */
export interface Layer {
  retry?: RetryOptions | false;
  /** null: a bare @Timeout(), resolved from the preset, then `defaults.timeout`, then 5 s. */
  timeout?: Duration | false | null;
  circuitBreaker?: CircuitBreakerOptions | false;
  bulkhead?: BulkheadOptions | false;
  preset?: string;
  fallback?: { target: string | symbol | FallbackFn; handleIf: FallbackOptions['handleIf'] };
}
export type LayerKey = keyof Layer;
