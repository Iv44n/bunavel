import type { Job } from 'bullmq';
import type { StandardSchemaV1 } from '@bunavel/core';

/** Job name → Standard Schema (zod, valibot, arktype...) for that job's data. */
export type JobSchemas = Readonly<Record<string, StandardSchemaV1>>;

/** A queue name and its typed jobs, from `defineQueue()`. */
export interface QueueDefinition<
  Name extends string = string,
  Jobs extends JobSchemas = JobSchemas,
> {
  readonly name: Name;
  readonly jobs: Jobs;
}

export type JobName<J extends JobSchemas> = Extract<keyof J, string>;
/** What a producer passes to `add()` (the schema's input). */
export type JobInput<J extends JobSchemas, N extends JobName<J>> = StandardSchemaV1.InferInput<
  J[N]
>;
/** What a handler gets in `job.data`, after validation (the schema's output). */
export type JobOutput<J extends JobSchemas, N extends JobName<J>> = StandardSchemaV1.InferOutput<
  J[N]
>;

/**
 * The job a handler receives for one job name of a defined queue, with `data` typed as the
 * schema's output: `transcode(job: JobOf<typeof AudioQueue, 'transcode'>)`.
 */
export type JobOf<D extends QueueDefinition, N extends JobName<D['jobs']>, Result = unknown> = Job<
  JobOutput<D['jobs'], N>,
  Result,
  N
>;
