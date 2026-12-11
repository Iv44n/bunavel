import type { CircuitBreakerOptions } from '../interfaces/circuit-breaker-options.interface';
import type { BreakerConfig } from '../interfaces/circuit-breaker-store.interface';
import type { ResilienceDefaults } from '../interfaces/policy-options.interface';
import type { ResolvedBreaker } from '../interfaces/resolved-stages.interface';
import { checkObject, fnOption, intOption } from './option-checks';
import { toMs } from './to-ms';

export function resolveBreaker(
  input: CircuitBreakerOptions,
  defaults: ResilienceDefaults['circuitBreaker'] = {},
  name: string,
  what = 'circuitBreaker',
  /** At decoration time the module defaults aren't known: only check what the input sets. */
  explicitOnly = false,
): ResolvedBreaker {
  checkObject(input, what);
  const threshold = input.failureRateThreshold ?? defaults.failureRateThreshold ?? 50;

  if (typeof threshold !== 'number' || !(threshold > 0 && threshold <= 100))
    throw new RangeError(`${what}.failureRateThreshold must be in (0, 100], got ${threshold}`);

  const w = input.slidingWindow ?? defaults.slidingWindow ?? { type: 'count', size: 20 };
  let window: BreakerConfig['window'];

  if (w.type === 'count')
    window = { type: 'count', size: intOption(w.size, 20, 1, `${what}.slidingWindow.size`) };
  else if (w.type === 'time') {
    const sizeMs = toMs(w.size, `${what}.slidingWindow.size`);

    if (sizeMs <= 0) throw new RangeError(`${what}.slidingWindow.size must be > 0`);

    window = { type: 'time', sizeMs };
  } else throw new TypeError(`${what}.slidingWindow.type must be 'count' or 'time'`);

  const minimumCalls = intOption(
    input.minimumCalls ?? defaults.minimumCalls,
    10,
    1,
    `${what}.minimumCalls`,
  );

  // A count window holds at most `size` calls: with fewer than minimumCalls it could never open.
  if (
    window.type === 'count' &&
    window.size < minimumCalls &&
    (!explicitOnly || (input.slidingWindow !== undefined && input.minimumCalls !== undefined))
  ) {
    throw new RangeError(
      `${what}: a count window of ${window.size} calls never reaches minimumCalls ${minimumCalls}, ` +
        'so the breaker could never open; make slidingWindow.size >= minimumCalls',
    );
  }

  return {
    name: input.name ?? name,
    config: {
      failureRateThreshold: threshold,
      minimumCalls,
      window,
      openDurationMs: toMs(
        input.openDuration ?? defaults.openDuration ?? 30_000,
        `${what}.openDuration`,
      ),
      halfOpenMaxCalls: intOption(
        input.halfOpenMaxCalls ?? defaults.halfOpenMaxCalls,
        1,
        1,
        `${what}.halfOpenMaxCalls`,
      ),
    },
    recordIf: fnOption(input.recordIf ?? defaults.recordIf, `${what}.recordIf`),
  };
}
