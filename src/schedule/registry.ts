import type { CronJob } from 'bun';

export type JobKind = 'cron' | 'interval' | 'timeout';

export interface ScheduleLogger {
  warn(message: string): void;
  error(message: string, error: unknown): void;
}

const consoleLogger: ScheduleLogger = {
  warn: (m) => console.warn(`[bunavel:schedule] ${m}`),
  error: (m, e) => console.error(`[bunavel:schedule] ${m}`, e),
};

export class ScheduledJob {
  running = false;
  runs = 0;
  /** Ticks skipped because the previous run was still in progress. */
  skipped = 0;
  lastRun: Date | undefined = undefined;
  lastError: unknown = undefined;
  private cronJob: CronJob | undefined = undefined;
  private timer: ReturnType<typeof setTimeout> | undefined = undefined;
  private startedAt = 0;

  constructor(
    readonly name: string,
    readonly kind: JobKind,
    /** Cron expression, or milliseconds for interval/timeout. */
    readonly schedule: string | number,
    private readonly fn: () => unknown,
    private readonly logger: ScheduleLogger,
    readonly timeZone?: string,
  ) {
    if (kind === 'cron') {
      try {
        Bun.cron.parse(schedule as string, Date.now(), { tz: timeZone });
      } catch (error) {
        throw new Error(`Scheduled job "${name}": ${(error as Error).message}`, { cause: error });
      }
    } else if (!(typeof schedule === 'number' && schedule > 0)) {
      throw new Error(`Scheduled job "${name}": ${kind} must be a positive number of milliseconds`);
    }
  }

  get active(): boolean {
    return this.cronJob !== undefined || this.timer !== undefined;
  }

  /**
   * Run now. Never rejects: errors are logged and kept on `lastError`. If the
   * previous run is still in progress, this tick is skipped (no overlap).
   */
  async run(): Promise<void> {
    if (this.running) {
      this.skipped++;
      this.logger.warn(`"${this.name}" is still running; skipping this tick`);
      return;
    }
    this.running = true;
    this.runs++;
    this.lastRun = new Date();
    try {
      await this.fn();
    } catch (error) {
      this.lastError = error;
      this.logger.error(`"${this.name}" failed`, error);
    } finally {
      this.running = false;
    }
  }

  start(): this {
    if (this.active) return this;
    this.startedAt = Date.now();
    if (this.kind === 'cron') {
      // Bun computes the next fire only after the callback settles, so cron runs never stack.
      this.cronJob = Bun.cron(this.schedule as string, () => this.run(), { tz: this.timeZone });
    } else if (this.kind === 'interval') {
      this.timer = setInterval(() => void this.run(), this.schedule as number);
    } else {
      this.timer = setTimeout(() => {
        this.timer = undefined;
        void this.run();
      }, this.schedule as number);
    }
    return this;
  }

  stop(): this {
    this.cronJob?.stop();
    this.cronJob = undefined;
    if (this.timer !== undefined) {
      clearTimeout(this.timer);
      clearInterval(this.timer);
      this.timer = undefined;
    }
    return this;
  }

  /** Next scheduled fire time, or null if inactive. */
  nextRun(): Date | null {
    if (!this.active) return null;
    if (this.kind === 'cron') return Bun.cron.parse(this.schedule as string, Date.now(), { tz: this.timeZone });
    const ms = this.schedule as number;
    if (this.kind === 'timeout') return new Date(this.startedAt + ms);
    const elapsed = Date.now() - this.startedAt;
    return new Date(this.startedAt + (Math.floor(elapsed / ms) + 1) * ms);
  }
}

/** Injectable registry of every scheduled job (decorated or added at runtime). */
export class SchedulerRegistry {
  private readonly jobs = new Map<string, ScheduledJob>();
  logger: ScheduleLogger = consoleLogger;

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

  addCron(name: string, expression: string, fn: () => unknown, options: { timeZone?: string } = {}): ScheduledJob {
    return this.add(new ScheduledJob(name, 'cron', expression, fn, this.logger, options.timeZone));
  }

  addInterval(name: string, ms: number, fn: () => unknown): ScheduledJob {
    return this.add(new ScheduledJob(name, 'interval', ms, fn, this.logger));
  }

  addTimeout(name: string, ms: number, fn: () => unknown): ScheduledJob {
    return this.add(new ScheduledJob(name, 'timeout', ms, fn, this.logger));
  }

  /** Stop and remove a job. */
  delete(name: string): boolean {
    this.jobs.get(name)?.stop();
    return this.jobs.delete(name);
  }

  stopAll(): void {
    for (const job of this.jobs.values()) job.stop();
  }

  onApplicationShutdown(): void {
    this.stopAll();
  }

  private add(job: ScheduledJob): ScheduledJob {
    if (this.jobs.has(job.name)) throw new Error(`A scheduled job named "${job.name}" already exists`);
    this.jobs.set(job.name, job);
    return job;
  }
}
