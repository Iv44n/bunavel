import type {
  BulkJobOptions,
  FlowProducer,
  Job,
  JobSchedulerTemplateOptions,
  JobsOptions,
  Queue,
  RepeatOptions,
} from 'bullmq';
import { InjectionToken, type StandardSchemaV1 } from '@bunavel/core';
import { REQUEST } from '@bunavel/core/internal';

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

/**
 * Declare a queue's job names and the schema of each one's data, once. Register it with
 * `QueueModule.registerQueue(AudioQueue)`, inject it with `inject(queueToken(AudioQueue))`,
 * and consume it with `@Processor(AudioQueue)`.
 *
 *   export const AudioQueue = defineQueue('audio', {
 *     transcode: z.object({ file: z.string(), bitrate: z.number().default(128) }),
 *   });
 */
export function defineQueue<const Name extends string, const Jobs extends JobSchemas>(
  name: Name,
  jobs: Jobs,
): QueueDefinition<Name, Jobs> {
  checkQueueName(name, 'defineQueue');
  for (const [job, schema] of Object.entries(jobs)) {
    if (!isStandardSchema(schema))
      throw new TypeError(
        `defineQueue('${name}'): job "${job}" needs a Standard Schema (zod, valibot, arktype...)`,
      );
  }
  return Object.freeze({ name, jobs });
}

export function isStandardSchema(value: unknown): value is StandardSchemaV1 {
  if ((typeof value !== 'object' && typeof value !== 'function') || value === null) return false;
  const std = (value as { '~standard'?: { validate?: unknown } })['~standard'];
  return typeof std === 'object' && std !== null && typeof std.validate === 'function';
}

export function checkQueueName(name: unknown, where: string): asserts name is string {
  if (typeof name !== 'string' || name === '')
    throw new TypeError(`${where}: queue name must be a non-empty string, got ${String(name)}`);
  // BullMQ builds keys as prefix:name:..., and refuses ':' in queue names.
  if (name.includes(':')) throw new TypeError(`${where}: queue name "${name}" cannot contain ':'`);
}

export type QueueRef = string | QueueDefinition;

export function queueNameOf(ref: QueueRef): string {
  return typeof ref === 'string' ? ref : ref.name;
}

// ---- tokens ----

const queueTokens = new Map<string, InjectionToken<unknown>>();

/**
 * Injection token of a registered queue (Nest's `getQueueToken()`):
 * `inject(queueToken('audio'))` gives the BullMQ `Queue`; with a definition,
 * `inject(queueToken(AudioQueue))` gives it as a `TypedQueue`.
 */
export function queueToken<J extends JobSchemas>(
  queue: QueueDefinition<string, J>,
): InjectionToken<TypedQueue<J>>;
export function queueToken(queue: string): InjectionToken<Queue>;
export function queueToken(queue: QueueRef): InjectionToken<unknown> {
  const name = queueNameOf(queue);
  let token = queueTokens.get(name);
  if (!token) queueTokens.set(name, (token = new InjectionToken(`Queue(${name})`)));
  return token;
}

const flowTokens = new Map<string, InjectionToken<FlowProducer>>();

/** Injection token of a flow producer registered with `QueueModule.registerFlowProducer({ name })`. */
export function flowProducerToken(name: string): InjectionToken<FlowProducer> {
  let token = flowTokens.get(name);
  if (!token) flowTokens.set(name, (token = new InjectionToken(`FlowProducer(${name})`)));
  return token;
}

/**
 * The current job inside a request-scoped (or transient) processor and its dependencies,
 * like Nest's `JOB_REF`. Each job gets its own scope, so `inject(JOB_REF)` works in any
 * provider built for it, and injecting it makes the provider request-scoped. It is the same
 * token as `REQUEST`, which is the job inside a job's scope.
 */
export const JOB_REF = REQUEST as InjectionToken<Job>;
