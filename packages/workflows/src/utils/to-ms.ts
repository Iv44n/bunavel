import type { Duration } from '../workflows.types';

const UNITS: Record<string, number> = { ms: 1, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 };

/**
 * A Duration in ms. `allowZero` accepts 0; everything else must be a finite number > 0.
 * Throws a RangeError naming `what` otherwise.
 */
export function toMs(value: Duration, what: string, allowZero = false): number {
  let ms: number = Number.NaN;

  if (typeof value === 'number') ms = value;
  else if (typeof value === 'string') {
    const match = /^(\d+(?:\.\d+)?)(ms|s|m|h|d)$/.exec(value.trim());

    if (match) ms = Number(match[1]) * UNITS[match[2]!]!;
  }

  if (!Number.isFinite(ms) || ms < 0 || (!allowZero && ms === 0)) {
    throw new RangeError(
      `${what} must be ${allowZero ? '>= 0' : '> 0'}: a number of ms or a string like '30s', got ${String(value)}`,
    );
  }

  return ms;
}

/** A positive integer option, or a RangeError naming it. */
export function toCount(value: unknown, what: string, fallback: number): number {
  if (value === undefined) return fallback;

  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1)
    throw new RangeError(`${what} must be a positive integer, got ${String(value)}`);

  return value;
}
