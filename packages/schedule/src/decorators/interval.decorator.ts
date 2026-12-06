import type { TimerOptions } from '../interfaces/timer-options.interface';
import { scheduled } from './scheduled.decorator';

/** Run every `ms` milliseconds. */
export const Interval = (ms: number, options: TimerOptions = {}) =>
  scheduled({ kind: 'interval', ms, options });
