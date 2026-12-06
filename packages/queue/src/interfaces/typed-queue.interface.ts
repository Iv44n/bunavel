import type {
  BulkJobOptions,
  Job,
  JobSchedulerTemplateOptions,
  JobsOptions,
  Queue,
  RepeatOptions,
} from 'bullmq';
import type { JobInput, JobName, JobSchemas } from './queue-definition.interface';

type AnyJobOf<J extends JobSchemas, Opts> = {
  [N in JobName<J>]: { name: N; data: JobInput<J, N>; opts?: Opts };
}[JobName<J>];

type SchedulerTemplateOf<J extends JobSchemas> = {
  [N in JobName<J>]: { name: N; data?: JobInput<J, N>; opts?: JobSchedulerTemplateOptions };
}[JobName<J>];

/**
 * A BullMQ `Queue` whose `add()`, `addBulk()` and `upsertJobScheduler()` only accept the
 * declared job names, each with its own data type. It is the Queue instance itself: the
 * typing is compile-time only, and workers validate data at run time. It extends `Queue`, so
 * it can be passed wherever one is expected (bull-board, helpers).
 *
 * One hole: a name typed as a union (`'a' | 'b'`) accepts the data of either job.
 */
export interface TypedQueue<J extends JobSchemas> extends Queue {
  add<N extends JobName<J>>(
    name: N,
    data: JobInput<J, N>,
    opts?: JobsOptions,
  ): Promise<Job<JobInput<J, N>, unknown, N>>;
  addBulk(jobs: Array<AnyJobOf<J, BulkJobOptions>>): Promise<Job[]>;
  upsertJobScheduler(
    jobSchedulerId: string,
    repeatOpts: Omit<RepeatOptions, 'key'>,
    jobTemplate?: SchedulerTemplateOf<J>,
  ): Promise<Job>;
}
