/** Milliseconds, or a string with a unit: `'200ms'`, `'1.5s'`, `'30s'`, `'5m'`, `'1h'`. */
export type Duration = number | `${number}ms` | `${number}s` | `${number}m` | `${number}h`;

const UNITS: Record<string, number> = { ms: 1, s: 1000, m: 60_000, h: 3_600_000 };

/** Parses a Duration to milliseconds; throws a RangeError naming `what` for anything else. */
export function toMs(value: unknown, what: string): number {
  let ms: number | undefined;
  if (typeof value === 'number') ms = value;
  else if (typeof value === 'string') {
    const m = /^(\d+(?:\.\d+)?|\.\d+)(ms|s|m|h)$/.exec(value.trim());
    if (m) ms = Number(m[1]) * UNITS[m[2]!]!;
  }
  if (ms === undefined || !Number.isFinite(ms) || ms < 0) {
    throw new RangeError(
      `${what} must be a duration >= 0 (ms, or '200ms', '1.5s', '5m', '1h'), got ${JSON.stringify(value)}`,
    );
  }
  return ms;
}

/** setTimeout clamps anything above 2^31-1 ms to ~1 ms: refuse such delays at config time. */
export const MAX_TIMER_MS = 2 ** 31 - 1;

export function toTimerMs(value: unknown, what: string): number {
  const ms = toMs(value, what);
  if (ms > MAX_TIMER_MS)
    throw new RangeError(`${what} must be at most 2^31-1 ms (about 24.8 days)`);
  return ms;
}
