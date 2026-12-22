import { HealthCheckError } from '../errors/health-check.error';
import type { HealthData } from '../health.types';
import type { HealthIndicator, IndicatorOptions } from '../interfaces/indicator.interface';
import { defineIndicator, limit, required } from '../utils/define-indicator';
import { loadSchedule, type ScheduledJobLike } from '../utils/peers';

export interface ScheduleCheckOptions extends IndicatorOptions {
  jobs?: string[];
  maxAgeMs?: number;
}

type JobState = { status: 'up' | 'down'; lastRun?: string; message?: string };

export function scheduleCheck(options: ScheduleCheckOptions = {}): HealthIndicator {
  const where = 'scheduleCheck()';
  const { jobs: names } = options;
  const maxAge = limit(where, 'maxAgeMs', options.maxAgeMs);

  return defineIndicator(where, 'schedule', options, async (ctx) => {
    const { SchedulerRegistry } = await loadSchedule();
    const registry = required(ctx.resolve(SchedulerRegistry), 'ScheduleModule');
    const registered = new Map(registry.list().map((job) => [job.name, job]));
    const jobs: Record<string, JobState> = {};

    for (const name of names ?? registered.keys()) jobs[name] = state(registered.get(name), maxAge);

    const data: HealthData = { jobs };
    const down = Object.keys(jobs).filter((name) => jobs[name]!.status === 'down');

    if (down.length > 0)
      throw new HealthCheckError(`${down.length} job(s) down: ${down.join(', ')}`, data);

    return data;
  });
}

function state(job: ScheduledJobLike | undefined, maxAge: number | undefined): JobState {
  if (!job) return { status: 'down', message: 'not registered' };

  const problems: string[] = [];

  if (!job.active) {
    if (job.kind !== 'timeout' || job.runs === 0) problems.push('not scheduled');
  } else if (maxAge !== undefined && job.kind !== 'timeout') {
    const since = Math.max(job.startedAt?.getTime() ?? 0, job.lastRun?.getTime() ?? 0);
    const age = Date.now() - since;

    if (age > maxAge) problems.push(`no run for ${age}ms > ${maxAge}ms`);
  }

  if (job.lastRunFailed) problems.push('last run failed');

  const lastRun = job.lastRun && { lastRun: job.lastRun.toISOString() };

  return problems.length > 0
    ? { status: 'down', ...lastRun, message: problems.join('; ') }
    : { status: 'up', ...lastRun };
}
