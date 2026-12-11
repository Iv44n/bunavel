import type { Job } from 'bullmq';
import type { ScheduledDef } from '../interfaces/decorator-metadata.interface';
import type { ScheduledOptions } from '../interfaces/scheduled-options.interface';
import { SCHEDULED } from '../queue.constants';
import type { ScheduleSpec } from '../queue.types';
import { addDef } from '../utils/add-def.util';
import { normalizeSchedule } from '../utils/normalize-schedule.util';

interface ScheduledMethodShape<This> {
  method(this: This, job: Job): unknown;
}
type ScheduledMethod<This> = ScheduledMethodShape<This>['method'];

/**
 * Run a provider method on a schedule through a BullMQ job scheduler, so it runs once per
 * tick across every instance of the app (unlike `@Cron`, which runs in each process). Ticks
 * are jobs: they retry with `jobOptions`, survive restarts and show in the status handler.
 */
export function Scheduled(schedule: ScheduleSpec, options: ScheduledOptions = {}) {
  const spec = normalizeSchedule(schedule);

  return <This>(_value: ScheduledMethod<This>, ctx: ClassMethodDecoratorContext<This>) => {
    addDef<ScheduledDef>('@Scheduled', ctx, SCHEDULED, {
      key: ctx.name,
      owner: ctx.metadata,
      schedule: spec,
      options,
    });
  };
}
