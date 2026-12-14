import { Injectable, NotFoundException, inject } from 'bunavel';
import { SchedulerRegistry, type ScheduledJob } from 'bunavel/schedule';

/** What GET /jobs shows of a scheduled job. */
export function describeJob(job: ScheduledJob) {
  return {
    name: job.name,
    kind: job.kind,
    schedule: job.schedule,
    active: job.active,
    nextRun: job.nextRun()?.toISOString() ?? null,
    runs: job.runs,
    lastRun: job.lastRun?.toISOString() ?? null,
  };
}

/** Looks jobs up in the SchedulerRegistry, by name, to run, stop or start them. */
@Injectable()
export class JobsService {
  private readonly scheduler = inject(SchedulerRegistry);

  list() {
    return this.scheduler.list().map(describeJob);
  }

  /** Runs a job now, outside its schedule, and waits for that run to finish. */
  async run(name: string) {
    const job = this.find(name);

    await job.run();

    return describeJob(job);
  }

  stop(name: string) {
    return describeJob(this.find(name).stop());
  }

  start(name: string) {
    return describeJob(this.find(name).start());
  }

  private find(name: string): ScheduledJob {
    if (!this.scheduler.has(name)) throw new NotFoundException(`No scheduled job named "${name}"`);

    return this.scheduler.get(name);
  }
}
