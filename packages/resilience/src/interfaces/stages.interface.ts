import type { BreakerImpl } from '../circuit-breaker';
import type { BulkheadState, RateLimiterState } from '../limits';
import type { ResolvedRetry } from './resolved-stages.interface';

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
