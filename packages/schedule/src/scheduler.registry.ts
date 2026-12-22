import { appLogger, currentModuleRef, instrumentationOf } from '@bunavel/core/internal';
import type { ScheduleLogger } from './interfaces/schedule-logger.interface';
import { MAX_TIMER_MS, consoleLogger } from './schedule.constants';
import type { JobLifecycle } from './schedule.types';
import { ScheduledJob } from './scheduled-job';

/** Injectable registry of every scheduled job (decorated or added at runtime). */
export class SchedulerRegistry {
  private readonly jobs = new Map<string, ScheduledJob>();
  logger: ScheduleLogger = appLogger('bunavel:schedule', consoleLogger);
  private readonly instrumentation = instrumentationOf(currentModuleRef());
  /** Max ms to wait for running jobs on shutdown. */
  shutdownTimeout = 10_000;
  private readonly oneOff: JobLifecycle = {
    starting: (job) => {
      if (this.jobs.get(job.name) !== job) this.add(job);
    },
    finished: (job) => {
      if (this.jobs.get(job.name) === job) this.jobs.delete(job.name);
    },
  };

  list(): ScheduledJob[] {
    return [...this.jobs.values()];
  }

  has(name: string): boolean {
    return this.jobs.has(name);
  }

  get(name: string): ScheduledJob {
    const job = this.jobs.get(name);

    if (!job) throw new Error(`No scheduled job named "${name}"`);

    return job;
  }

  addCron(
    name: string,
    expression: string,
    fn: () => unknown,
    options: { timeZone?: string } = {},
  ): ScheduledJob {
    return this.add(
      new ScheduledJob(
        name,
        'cron',
        expression,
        fn,
        this.logger,
        options.timeZone,
        this.instrumentation,
      ),
    );
  }

  addInterval(name: string, ms: number, fn: () => unknown): ScheduledJob {
    return this.add(
      new ScheduledJob(name, 'interval', ms, fn, this.logger, undefined, this.instrumentation),
    );
  }

  addTimeout(name: string, ms: number, fn: () => unknown): ScheduledJob {
    return this.add(
      new ScheduledJob(
        name,
        'timeout',
        ms,
        fn,
        this.logger,
        undefined,
        this.instrumentation,
        this.oneOff,
      ),
    );
  }

  /** @internal */
  addDeclaredTimeout(name: string, ms: number, fn: () => unknown): ScheduledJob {
    return this.add(
      new ScheduledJob(name, 'timeout', ms, fn, this.logger, undefined, this.instrumentation),
    );
  }

  /** Stop and remove a job. */
  delete(name: string): boolean {
    this.jobs.get(name)?.stop();

    return this.jobs.delete(name);
  }

  stopAll(): void {
    for (const job of this.jobs.values()) job.stop();
  }

  /**
   * Stop scheduling, then wait (up to `shutdownTimeout`) for jobs that are mid-run,
   * so they finish before other modules close the connections they use.
   */
  // Runs in the beforeApplicationShutdown phase, so jobs finish while the
  // connections they use (closed in onApplicationShutdown) are still open.
  async beforeApplicationShutdown(): Promise<void> {
    this.stopAll();
    const running = this.list().filter((j) => j.running);

    if (running.length === 0) return;

    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<'timeout'>((resolve) => {
      // setTimeout clamps delays above 2^31-1 ms (and Infinity) to ~1 ms: treat those as "wait forever".
      if (Number.isFinite(this.shutdownTimeout) && this.shutdownTimeout <= MAX_TIMER_MS) {
        timer = setTimeout(() => resolve('timeout'), this.shutdownTimeout);
      }
    });
    const result = await Promise.race([
      Promise.all(running.map((j) => j.idle())).then(() => 'done' as const),
      timedOut,
    ]);

    clearTimeout(timer);
    this.stopAll();

    if (result === 'timeout') {
      const still = running.filter((j) => j.running).map((j) => j.name);

      this.logger.warn(
        `shutdown timed out after ${this.shutdownTimeout}ms; still running: ${still.join(', ')}`,
      );
    }
  }

  private add(job: ScheduledJob): ScheduledJob {
    if (this.jobs.has(job.name))
      throw new Error(`A scheduled job named "${job.name}" already exists`);

    this.jobs.set(job.name, job);

    return job;
  }
}
