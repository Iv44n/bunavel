import type { BulkheadOptions } from '../interfaces/bulkhead-options.interface';
import type { ResilienceDefaults } from '../interfaces/policy-options.interface';
import type { ResolvedBulkhead } from '../interfaces/resolved-stages.interface';
import { checkObject, intOption } from './option-checks';
import { toTimerMs } from './to-timer-ms';

export function resolveBulkhead(
  input: BulkheadOptions,
  defaults: ResilienceDefaults['bulkhead'] = {},
  name: string,
  what = 'bulkhead',
): ResolvedBulkhead {
  checkObject(input, what);
  const timeout = input.queueTimeout ?? defaults.queueTimeout;

  return {
    name: input.name ?? name,
    config: {
      maxConcurrent: intOption(
        input.maxConcurrent ?? defaults.maxConcurrent,
        10,
        1,
        `${what}.maxConcurrent`,
      ),
      maxQueue: intOption(input.maxQueue ?? defaults.maxQueue, 0, 0, `${what}.maxQueue`),
      queueTimeoutMs:
        timeout === undefined ? undefined : toTimerMs(timeout, `${what}.queueTimeout`),
    },
  };
}
