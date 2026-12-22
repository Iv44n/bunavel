import { type Instrumentation, observe, runDetached, runOutsideCall } from '@bunavel/core/internal';
import type { CronJob } from 'bun';
import type { ScheduleLogger } from './interfaces/schedule-logger.interface';
import { MAX_TIMER_MS } from './schedule.constants';
import type { JobKind, JobLifecycle } from './schedule.types';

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
  private fired = false;
  private current: Promise<void> | undefined = undefined;

  constructor(
    readonly name: string,
    readonly kind: JobKind,
    /** Cron expression, or milliseconds for interval/timeout. */
    readonly schedule: string | number,
    private readonly fn: () => unknown,
    private readonly logger: ScheduleLogger,
    readonly timeZone?: string,
    /** The app's observability hooks: each run is observed while it has observers. */
    private readonly instrumentation?: Instrumentation,
    private readonly lifecycle?: JobLifecycle,
  ) {
    if (kind === 'cron') {
      let next: Date | null;

      try {
        next = Bun.cron.parse(schedule as string, Date.now(), { tz: timeZone });
      } catch (error) {
        throw new Error(`Scheduled job "${name}": ${(error as Error).message}`, { cause: error });
      }

      // parse() returns null (instead of throwing) when nothing matches within 8 years, e.g.
      // Feb 30; Bun.cron() would then throw at start(), after other jobs had started.
      if (next === null) throw new Error(`Scheduled job "${name}": cron "${schedule}" never fires`);
    } else if (!(typeof schedule === 'number' && schedule >= 1)) {
      // Bun truncates a timer delay to whole ms with a floor of 1, so 0.5 would fire every 1 ms.
      throw new Error(
        `Scheduled job "${name}": ${kind} must be a positive number of milliseconds (at least 1)`,
      );
    } else if (schedule > MAX_TIMER_MS) {
      // A longer delay (Infinity included) overflows the timer: an interval would fire every
      // millisecond, a timeout once, right away.
      const hint =
        kind === 'interval'
          ? 'use @Cron() or addCron() for a longer schedule'
          : 'use a delayed queue job for a longer delay';

      throw new Error(
        `Scheduled job "${name}": ${kind} must be at most ${MAX_TIMER_MS} ms (about 24.8 days); ${hint}`,
      );
    }
  }

  get active(): boolean {
    return this.cronJob !== undefined || this.timer !== undefined;
  }

  /**
   * Run now. Never rejects: errors are logged and kept on `lastError`. If the
   * previous run is still in progress, this tick is skipped (no overlap).
   */
  run(): Promise<void> {
    if (this.running) {
      this.skipped++;
      this.logger.warn(`"${this.name}" is still running; skipping this tick`);

      return Promise.resolve();
    }

    this.running = true;
    this.runs++;
    this.lastRun = new Date();
    this.current = (async () => {
      try {
        // Outside any call: a job registered or run from a request isn't refused, nor its
        // transactions rolled back, once that request aborts.
        await observe(
          this.instrumentation,
          () => ({
            kind: 'internal',
            op: 'schedule',
            name: this.name,
            root: true,
            attributes: { 'bunavel.schedule.kind': this.kind },
          }),
          () => runOutsideCall(() => this.fn()),
        );
      } catch (error) {
        this.lastError = error;
        this.logger.error(`"${this.name}" failed`, error);
      } finally {
        this.running = false;
        this.current = undefined;

        if (this.fired) this.lifecycle?.finished(this);
      }
    })();

    return this.current;
  }

  /** Resolves when the in-progress run (if any) settles. Never rejects. */
  idle(): Promise<void> {
    return this.current ?? Promise.resolve();
  }

  start(): this {
    if (this.active) return this;

    this.lifecycle?.starting(this);

    // Timers keep the async context they were made in: one started in a request would hold
    // its Context (and see its call, observed call included) for as long as the job lives.
    runDetached(() => this.startTimer());

    return this;
  }

  private startTimer(): void {
    this.startedAt = Date.now();
    this.fired = false;

    if (this.kind === 'cron') {
      // Bun computes the next fire only after the callback settles, so cron runs never stack.
      this.cronJob = Bun.cron(this.schedule as string, () => this.run(), { tz: this.timeZone });
    } else if (this.kind === 'interval') {
      this.timer = setInterval(() => void this.run(), this.schedule as number);
    } else {
      this.timer = setTimeout(() => {
        this.timer = undefined;
        this.fired = true;
        void this.run();
      }, this.schedule as number);
    }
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

    if (this.kind === 'cron')
      return Bun.cron.parse(this.schedule as string, Date.now(), { tz: this.timeZone });

    const ms = this.schedule as number;

    if (this.kind === 'timeout') return new Date(this.startedAt + ms);

    const elapsed = Date.now() - this.startedAt;

    return new Date(this.startedAt + (Math.floor(elapsed / ms) + 1) * ms);
  }
}
