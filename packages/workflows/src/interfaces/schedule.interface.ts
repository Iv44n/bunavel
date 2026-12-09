import type { Duration } from '../workflows.types';

/** A schedule's occurrence, as `ctx.schedule` shows it and `input()` gets it. */
export interface ScheduleOccurrence {
  readonly scheduleId: string;
  /** The occurrence id: `<scheduleId>@<ISO time>` (the instance id it starts). */
  readonly id: string;
  /** When it was due. */
  readonly at: Date;
}

export type MissedPolicy = 'skip' | 'once' | 'all';
export type OverlapPolicy = 'skip' | 'allow' | 'cancel-previous' | 'buffer-one';

export interface WorkflowScheduleOptions<I = unknown> {
  /** Cron: 5 fields, or 6 with seconds first. Nicknames such as `@daily` work. */
  cron?: string;
  /** A fixed interval from `startAt` (or the schedule's creation). */
  every?: Duration;
  /** IANA time zone the cron is read in. Default `'UTC'`. */
  tz?: string;
  /** No occurrence before this. */
  startAt?: Date | number | string;
  /** No occurrence after this. */
  endAt?: Date | number | string;
  /** Stop after this many started occurrences. */
  limit?: number;
  /**
   * Occurrences that came due while no worker ran (downtime, a long pause of the process):
   * `'skip'` (default) starts none of them, `'once'` starts the latest, `'all'` starts every
   * one (at most the latest 100; needs `overlap: 'allow'`).
   */
  missed?: MissedPolicy;
  /**
   * When the previous occurrence's instance is still unfinished: `'skip'` (default) this one,
   * `'allow'` it to run alongside, `'cancel-previous'`, or `'buffer-one'` (start it once the
   * previous ends; one at most is held).
   */
  overlap?: OverlapPolicy;
  /** Priority of the instances it starts. */
  priority?: number;
  /** The input of each instance: a value, or (declared schedules) a function of the occurrence. */
  input?: I | ((occurrence: ScheduleOccurrence) => I);
  /** Created paused. */
  paused?: boolean;
}

/** A schedule as the store keeps it. */
export interface WorkflowScheduleInfo {
  readonly id: string;
  readonly workflow: string;
  readonly cron: string | undefined;
  readonly every: number | undefined;
  readonly tz: string;
  readonly startAt: Date | undefined;
  readonly endAt: Date | undefined;
  readonly limit: number | undefined;
  readonly missed: MissedPolicy;
  readonly overlap: OverlapPolicy;
  readonly priority: number | undefined;
  /** The stored input (a declared schedule's `input()` function isn't stored). */
  readonly input: unknown;
  readonly paused: boolean;
  /** `'code'` (declared on `@Workflow`) or `'api'` (`schedules.upsert()`). */
  readonly source: 'code' | 'api';
  readonly nextAt: Date | undefined;
  readonly lastAt: Date | undefined;
  /** Occurrences started so far. */
  readonly fired: number;
  readonly lastInstanceId: string | undefined;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}
