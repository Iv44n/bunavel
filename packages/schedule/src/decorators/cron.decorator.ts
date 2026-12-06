import type { CronOptions } from '../interfaces/cron-options.interface';
import { scheduled } from './scheduled.decorator';

/** Run on a 5-field cron schedule or nickname (`@hourly`), via Bun's native in-process cron. */
export const Cron = (expression: string, options: CronOptions = {}) =>
  scheduled({ kind: 'cron', expression, options });
