import type { ResilienceDefaults } from '../interfaces/policy-options.interface';
import type { RateLimitOptions } from '../interfaces/rate-limit-options.interface';
import type { ResolvedRateLimit } from '../interfaces/resolved-stages.interface';
import { checkObject, intOption } from './option-checks';
import { toMs } from './to-ms';
import { toTimerMs } from './to-timer-ms';

export function resolveRateLimit(
  input: RateLimitOptions,
  defaults: ResilienceDefaults['outboundRateLimit'] = {},
  name: string,
  what = 'outboundRateLimit',
): ResolvedRateLimit {
  checkObject(input, what);
  const intervalMs = toMs(input.interval ?? defaults.interval, `${what}.interval`);

  if (intervalMs <= 0) throw new RangeError(`${what}.interval must be > 0`);

  return {
    name: input.name ?? name,
    config: {
      limit: intOption(input.limit ?? defaults.limit, Number.NaN, 1, `${what}.limit`),
      intervalMs,
      maxWaitMs: toTimerMs(input.maxWait ?? defaults.maxWait ?? 0, `${what}.maxWait`),
    },
  };
}
