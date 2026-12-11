import { appLogger } from '@bunavel/core/internal';
import type { PolicyOptions } from '../interfaces/policy-options.interface';
import type { ResilienceLogger } from '../interfaces/resilience-logger.interface';
import type { ResilienceModuleOptions } from '../interfaces/resilience-module-options.interface';
import type { ResolvedResilienceOptions } from '../interfaces/resolved-resilience-options.interface';
import { checkPolicyOptions } from './check-policy-options';

const consoleLogger: ResilienceLogger = {
  log: (m) => console.log(`[bunavel:resilience] ${m}`),
  warn: (m) => console.warn(`[bunavel:resilience] ${m}`),
};

export function resolveModuleOptions(
  input: ResilienceModuleOptions = {},
): ResolvedResilienceOptions {
  if (typeof input !== 'object' || input === null)
    throw new TypeError('ResilienceModule: options must be an object');

  const defaults = input.defaults ?? {};

  // Defaults are checked through a stage that uses them, so bad values fail here, at boot.
  checkPolicyOptions(
    {
      retry: {},
      ...(defaults.timeout === undefined ? {} : { timeout: defaults.timeout }),
      circuitBreaker: {},
      bulkhead: {},
    },
    defaults,
    'ResilienceModule defaults',
  );
  const presets: Record<string, PolicyOptions> = {};

  for (const [name, preset] of Object.entries(input.presets ?? {})) {
    checkPolicyOptions(preset, defaults, `ResilienceModule preset '${name}'`);
    presets[name] = preset;
  }

  const logger =
    input.logger === false
      ? undefined
      : (input.logger ?? appLogger('bunavel:resilience', consoleLogger));

  return {
    defaults,
    presets: Object.freeze(presets),
    mapErrors: input.mapErrors ?? true,
    logger,
    events: input.events ?? true,
    store: input.store,
  };
}
