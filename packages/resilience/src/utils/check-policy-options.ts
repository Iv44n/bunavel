import type { PolicyOptions, ResilienceDefaults } from '../interfaces/policy-options.interface';
import { checkObject } from './option-checks';
import { resolveBreaker } from './resolve-breaker';
import { resolveBulkhead } from './resolve-bulkhead';
import { resolveRateLimit } from './resolve-rate-limit';
import { resolveRetry } from './resolve-retry';
import { resolveTimeout } from './resolve-timeout';

/** Checks every stage of a preset (or create() options) eagerly, so bad config fails at boot. */
export function checkPolicyOptions(
  options: PolicyOptions,
  defaults: ResilienceDefaults,
  what: string,
): void {
  checkObject(options, what);
  const known = new Set(['retry', 'timeout', 'circuitBreaker', 'bulkhead', 'outboundRateLimit']);

  for (const key of Object.keys(options)) {
    if (!known.has(key))
      throw new TypeError(
        `${what}: unknown stage '${key}' (expected retry, timeout, circuitBreaker, bulkhead or outboundRateLimit)`,
      );
  }

  if (options.retry) resolveRetry(options.retry, defaults.retry, `${what}.retry`);

  if (options.timeout !== undefined && options.timeout !== false)
    resolveTimeout(options.timeout, `${what}.timeout`);

  if (options.circuitBreaker)
    resolveBreaker(options.circuitBreaker, defaults.circuitBreaker, 'x', `${what}.circuitBreaker`);

  if (options.bulkhead)
    resolveBulkhead(options.bulkhead, defaults.bulkhead, 'x', `${what}.bulkhead`);

  if (options.outboundRateLimit)
    resolveRateLimit(
      options.outboundRateLimit,
      defaults.outboundRateLimit,
      'x',
      `${what}.outboundRateLimit`,
    );
}
