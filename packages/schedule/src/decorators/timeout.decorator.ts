import type { TimerOptions } from '../interfaces/timer-options.interface';
import { scheduled } from './scheduled.decorator';

/** Run once, `ms` milliseconds after the scheduler starts. */
export const Timeout = (ms: number, options: TimerOptions = {}) =>
  scheduled({ kind: 'timeout', ms, options });
