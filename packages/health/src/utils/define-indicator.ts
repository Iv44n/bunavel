import type { HealthIndicator, IndicatorOptions } from '../interfaces/indicator.interface';

const MAX_TIMER_MS = 2 ** 31 - 1;

/** @internal */
export function checkTimeout(where: string, ms: unknown): number {
  if (typeof ms !== 'number' || !(ms > 0) || ms > MAX_TIMER_MS)
    throw new Error(`${where}: timeout must be a number of ms from 1 to 2^31-1, got ${String(ms)}`);

  return ms;
}

/** @internal */
export function checkName(where: string, name: unknown): string {
  if (typeof name !== 'string' || name === '')
    throw new Error(`${where}: name must be a non-empty string, got ${String(name)}`);

  return name;
}

export function limit(where: string, name: string, value: unknown): number | undefined {
  if (value === undefined) return undefined;

  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0)
    throw new Error(`${where}: ${name} must be a number >= 0, got ${String(value)}`);

  return value;
}

/** @internal Builds a built-in indicator, validating its name and timeout at boot. */
export function defineIndicator(
  where: string,
  defaultName: string,
  options: IndicatorOptions | undefined,
  check: HealthIndicator['check'],
): HealthIndicator {
  const name = checkName(where, options?.name ?? defaultName);
  const timeout = options?.timeout === undefined ? undefined : checkTimeout(where, options.timeout);

  return { name, timeout, check };
}

/** @internal A provider an indicator needs, or a clear error. */
export function required<T>(value: T | undefined, what: string): T {
  if (value === undefined) throw new Error(`${what} is not registered`);

  return value;
}
