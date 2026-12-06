import type { ScheduleLogger } from './interfaces/schedule-logger.interface';

export const SCHEDULED = Symbol.for('bunavel:scheduled');

export const consoleLogger: ScheduleLogger = {
  warn: (m) => console.warn(`[bunavel:schedule] ${m}`),
  error: (m, e) => console.error(`[bunavel:schedule] ${m}`, e),
};
