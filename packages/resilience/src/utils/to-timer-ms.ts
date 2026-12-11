import { MAX_TIMER_MS } from '../resilience.constants';
import { toMs } from './to-ms';

export function toTimerMs(value: unknown, what: string): number {
  const ms = toMs(value, what);

  if (ms > MAX_TIMER_MS)
    throw new RangeError(`${what} must be at most 2^31-1 ms (about 24.8 days)`);

  return ms;
}
