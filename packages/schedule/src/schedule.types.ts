import type { CronOptions } from './interfaces/cron-options.interface';
import type { TimerOptions } from './interfaces/timer-options.interface';
import type { ScheduledJob } from './scheduled-job';

export type JobKind = 'cron' | 'interval' | 'timeout';

export type ScheduledDef =
  | { kind: 'cron'; key: string | symbol; expression: string; options: CronOptions }
  | { kind: 'interval' | 'timeout'; key: string | symbol; ms: number; options: TimerOptions };

export type NoArgMethod<This> = (this: This) => unknown;
export type WithoutKey<T> = T extends unknown ? Omit<T, 'key'> : never;

export interface JobLifecycle {
  starting(job: ScheduledJob): void;
  finished(job: ScheduledJob): void;
}
