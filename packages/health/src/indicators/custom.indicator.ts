import { HealthCheckError } from '../errors/health-check.error';
import type { HealthData } from '../health.types';
import type { HealthIndicator, IndicatorOptions } from '../interfaces/indicator.interface';
import { defineIndicator } from '../utils/define-indicator';

/**
 * What a custom check returns: nothing or `true` (up), `false` (down), or data to report
 * with an up status. Throw (a `HealthCheckError` to add data) for down with a message.
 */
export type CustomCheckResult = void | boolean | HealthData;

/**
 * A check from a function: `custom('stripe', async (signal) => { ... })`. The signal aborts
 * at the timeout.
 */
export function custom(
  name: string,
  fn: (signal: AbortSignal) => CustomCheckResult | Promise<CustomCheckResult>,
  options: Omit<IndicatorOptions, 'name'> = {},
): HealthIndicator {
  return defineIndicator('custom()', name, { ...options, name }, async (ctx) => {
    const result = await fn(ctx.signal);

    if (result === false) throw new HealthCheckError('check returned false');

    return typeof result === 'object' && result !== null ? result : undefined;
  });
}
