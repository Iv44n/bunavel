import type { ScheduledDef } from '../interfaces/decorator-metadata.interface';
import type { ScheduleSpec } from '../queue.types';

export function normalizeSchedule(schedule: ScheduleSpec): ScheduledDef['schedule'] {
  if (typeof schedule === 'string') schedule = { pattern: schedule };

  if (typeof schedule === 'object' && schedule !== null) {
    if ('every' in schedule) {
      const every = schedule.every;

      if (typeof every === 'number' && Number.isInteger(every) && every > 0) return { every };

      throw new TypeError(
        `@Scheduled: every must be a positive integer of ms, got ${String(every)}`,
      );
    }

    if ('pattern' in schedule && typeof schedule.pattern === 'string' && schedule.pattern.trim())
      return { pattern: schedule.pattern };
  }

  throw new TypeError(
    `@Scheduled: expected a cron pattern, { pattern } or { every: ms }, got ${JSON.stringify(schedule)}`,
  );
}
