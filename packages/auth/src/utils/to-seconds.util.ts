import type { JwtDuration } from '../interfaces/jwt-options.interface';

const UNITS: Record<string, number> = { s: 1, m: 60, h: 3600, d: 86_400, w: 604_800 };

/** A JwtDuration in seconds (a number is seconds already); throws a RangeError naming `what`. @internal */
export function toSeconds(value: JwtDuration, what: string): number {
  let seconds = Number.NaN;

  if (typeof value === 'number') seconds = value;
  else if (typeof value === 'string') {
    const match = /^(\d+(?:\.\d+)?)\s*(s|m|h|d|w)$/.exec(value.trim());

    if (match) seconds = Number(match[1]) * UNITS[match[2]!]!;
  }

  if (!Number.isFinite(seconds) || seconds < 0)
    throw new RangeError(
      `JWT: ${what} must be a number of seconds >= 0 or a string like '15m', got ${String(value)}`,
    );

  return seconds;
}
