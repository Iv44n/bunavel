import { toTimerMs } from './to-timer-ms';

export function resolveTimeout(input: unknown, what = 'timeout'): number {
  const ms = toTimerMs(input, what);

  if (ms === 0) throw new RangeError(`${what} must be greater than 0 (use false to turn it off)`);

  return ms;
}
