import type { JobSchedulerTemplateOptions } from 'bullmq';

export interface ScheduledOptions {
  /** Job scheduler id, and the job name. Default `ClassName.method`. Must be unique per config. */
  name?: string;
  /**
   * IANA time zone for a cron pattern, e.g. `'UTC'`. Default: the local time zone of whichever
   * process computes the next run, so set it when instances may differ.
   */
  tz?: string;
  /** Data for every job (the method gets it as `job.data`). */
  data?: unknown;
  /** Job options for every job: attempts, backoff, removeOnComplete... */
  jobOptions?: JobSchedulerTemplateOptions;
  /**
   * Run the first job straight away instead of at the next tick (BullMQ `immediately`). For a
   * cron pattern only: an `{ every }` schedule always runs its first job at once, so it is
   * ignored there.
   */
  immediately?: boolean;
  /** Stop after this many runs. */
  limit?: number;
  /** QueueModule config whose scheduler queue runs it. Default: the default config. */
  configKey?: string;
}
