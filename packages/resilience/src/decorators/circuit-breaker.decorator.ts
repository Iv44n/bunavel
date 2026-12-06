import type { CircuitBreakerOptions } from '../interfaces/circuit-breaker-options.interface';
import type { ResilienceDecorator } from '../interfaces/resilience-decorator.interface';
import { resolveBreaker } from '../utils/resolve-breaker';
import { decorator } from './resilience.wrapper';

/**
 * Stop calling a failing dependency (Nest's `@CircuitBreaker()`): once `failureRateThreshold`%
 * of the window's calls fail (with at least `minimumCalls`), calls fail fast with
 * CircuitOpenError (503 + Retry-After) for `openDuration`, then probes decide.
 */
export function CircuitBreaker(options: CircuitBreakerOptions | false = {}): ResilienceDecorator {
  if (options !== false) resolveBreaker(options, {}, 'x', '@CircuitBreaker', true);
  return decorator('circuitBreaker', options);
}
