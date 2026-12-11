import type { JobSchedulerJson } from 'bullmq';
import { stable } from './stable.util';

/** Whether a stored job scheduler already has these settings (`immediately` isn't stored). */
export function sameScheduler(
  stored: JobSchedulerJson | undefined,
  repeat: { pattern?: string; every?: number; tz?: string; limit?: number },
  template: { name: string; data: unknown; opts: unknown },
): boolean {
  if (!stored) return false;

  return (
    stored.pattern === repeat.pattern &&
    stored.every === repeat.every &&
    stored.tz === repeat.tz &&
    stored.limit === repeat.limit &&
    stored.name === template.name &&
    stable(stored.template?.data) === stable(template.data) &&
    stable(stored.template?.opts) === stable(template.opts)
  );
}
