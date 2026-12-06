import type { CircuitState } from '../resilience.types';
import type { BreakerConfig, CircuitBreakerStats } from './circuit-breaker-store.interface';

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
