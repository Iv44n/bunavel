import type {
  Job,
  JobSchedulerTemplateOptions,
  QueueEventsListener as BullQueueEventsListener,
  QueueEventsOptions,
  WorkerListener,
  WorkerOptions,
} from 'bullmq';
import type { Class } from '@bunavel/core';
import { ownList } from '@bunavel/core/internal';
import type { QueueClient } from './connection';
import { checkQueueName, queueNameOf, type QueueRef } from './definition';

const PROCESSOR = Symbol.for('bunavel:queue:processor');
const PROCESS = Symbol.for('bunavel:queue:process');
const WORKER_EVENTS = Symbol.for('bunavel:queue:worker-events');
const EVENTS_LISTENER = Symbol.for('bunavel:queue:events-listener');
const QUEUE_EVENTS = Symbol.for('bunavel:queue:queue-events');
const SCHEDULED = Symbol.for('bunavel:queue:scheduled');

/** BullMQ worker options, minus what QueueModule sets (connection, prefix, autorun). */
export type ProcessorOptions = Omit<WorkerOptions, 'connection' | 'prefix' | 'autorun'> & {
  /** Driver for this worker's connections. Default: the config's `client`, else `'ioredis'`. */
  client?: QueueClient;
};

export type QueueEventsListenerOptions = Omit<
  QueueEventsOptions,
  'connection' | 'prefix' | 'autorun'
> & {
  /** Driver for the events connection. Default: the config's `client`, else `'ioredis'`. */
  client?: QueueClient;
  /** Config to use when the queue isn't registered here (it is inherited when it is). */
  configKey?: string;
  /** Key prefix when the queue isn't registered here. */
  prefix?: string;
};

export interface ProcessorDef {
  queue: string;
  options: ProcessorOptions;
}
export interface ProcessDef {
  key: string | symbol;
  /** Metadata object of the class that declared it. */
  owner: object;
  name: string;
}
export interface WorkerEventDef {
  key: string | symbol;
  /** Metadata object of the class that declared it. */
  owner: object;
  event: keyof WorkerListener;
}
export interface EventsListenerDef {
  queue: string;
  options: QueueEventsListenerOptions;
}
export interface QueueEventDef {
  key: string | symbol;
  /** Metadata object of the class that declared it. */
  owner: object;
  event: keyof BullQueueEventsListener;
}

/**
 * Make a provider the consumer of a registered queue (Nest's `@Processor()`). Jobs go to
 * the `@Process(name)` method for their name, else to a `process(job)` method. Workers start
 * after bootstrap. A request-scoped or transient class gets a new instance per job.
 *
 *   @Processor(AudioQueue, { concurrency: 4 })
 *   class AudioConsumer {
 *     @Process('transcode') transcode(job: JobOf<typeof AudioQueue, 'transcode'>) {}
 *   }
 */
export function Processor(queue: QueueRef, options: ProcessorOptions = {}) {
  const name = queueNameOf(queue);
  checkQueueName(name, '@Processor');
  return (_target: Class, ctx: ClassDecoratorContext) => {
    ctx.metadata[PROCESSOR] = { queue: name, options } satisfies ProcessorDef;
  };
}

// Method syntax makes the parameter bivariant, so a handler can narrow it (`JobOf<...>`).
interface ProcessMethodShape<This> {
  method(this: This, job: Job, token?: string, signal?: AbortSignal): unknown;
}
type ProcessMethod<This> = ProcessMethodShape<This>['method'];

/** Handle jobs with this name in a `@Processor` class. The method gets `(job, token, signal)`. */
export function Process(name: string) {
  if (typeof name !== 'string' || name === '')
    throw new TypeError(`@Process: job name must be a non-empty string, got ${String(name)}`);
  return <This>(_value: ProcessMethod<This>, ctx: ClassMethodDecoratorContext<This>) => {
    addDef<ProcessDef>('@Process', ctx, PROCESS, { key: ctx.name, owner: ctx.metadata, name });
  };
}

/**
 * Listen to this processor's BullMQ Worker events (Nest's `@OnWorkerEvent()`): `'completed'`,
 * `'failed'`, `'progress'`, `'active'`, `'stalled'`, `'error'`... The method's parameters are
 * checked against BullMQ's `WorkerListener`. Needs a singleton processor.
 */
export function OnWorkerEvent<E extends keyof WorkerListener>(event: E) {
  return <This>(
    _value: (this: This, ...args: Parameters<WorkerListener[E]>) => unknown,
    ctx: ClassMethodDecoratorContext<This>,
  ) => {
    addDef<WorkerEventDef>('@OnWorkerEvent', ctx, WORKER_EVENTS, {
      key: ctx.name,
      owner: ctx.metadata,
      event,
    });
  };
}

/**
 * Listen to a queue's global events, from any process (Nest's `@QueueEventsListener()`).
 * Each listener class gets its own BullMQ `QueueEvents` (one blocking connection). Methods
 * marked `@OnQueueEvent(event)` receive BullMQ's `(args, id)`.
 */
export function QueueEventsListener(queue: QueueRef, options: QueueEventsListenerOptions = {}) {
  const name = queueNameOf(queue);
  checkQueueName(name, '@QueueEventsListener');
  return (_target: Class, ctx: ClassDecoratorContext) => {
    ctx.metadata[EVENTS_LISTENER] = { queue: name, options } satisfies EventsListenerDef;
  };
}

/** A QueueEvents event (`'completed'`, `'failed'`, `'progress'`...) in a `@QueueEventsListener`. */
export function OnQueueEvent<E extends keyof BullQueueEventsListener>(event: E) {
  return <This>(
    _value: (this: This, ...args: Parameters<BullQueueEventsListener[E]>) => unknown,
    ctx: ClassMethodDecoratorContext<This>,
  ) => {
    addDef<QueueEventDef>('@OnQueueEvent', ctx, QUEUE_EVENTS, {
      key: ctx.name,
      owner: ctx.metadata,
      event,
    });
  };
}

// ---- @Scheduled ----

/** A cron pattern (5 or 6 fields, BullMQ's cron-parser), `{ pattern }`, or `{ every: ms }`. */
export type ScheduleSpec = string | { pattern: string } | { every: number };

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
  /** Run the first job straight away instead of at the next tick (BullMQ `immediately`). */
  immediately?: boolean;
  /** Stop after this many runs. */
  limit?: number;
  /** QueueModule config whose scheduler queue runs it. Default: the default config. */
  configKey?: string;
}

export interface ScheduledDef {
  key: string | symbol;
  /** Metadata object of the class that declared it. */
  owner: object;
  schedule: { pattern: string } | { every: number };
  options: ScheduledOptions;
}

interface ScheduledMethodShape<This> {
  method(this: This, job: Job): unknown;
}
type ScheduledMethod<This> = ScheduledMethodShape<This>['method'];

/**
 * Run a provider method on a schedule through a BullMQ job scheduler, so it runs once per
 * tick across every instance of the app (unlike `@Cron`, which runs in each process). Ticks
 * are jobs: they retry with `jobOptions`, survive restarts and show in the status handler.
 */
export function Scheduled(schedule: ScheduleSpec, options: ScheduledOptions = {}) {
  const spec = normalizeSchedule(schedule);
  return <This>(_value: ScheduledMethod<This>, ctx: ClassMethodDecoratorContext<This>) => {
    addDef<ScheduledDef>('@Scheduled', ctx, SCHEDULED, {
      key: ctx.name,
      owner: ctx.metadata,
      schedule: spec,
      options,
    });
  };
}

function normalizeSchedule(schedule: ScheduleSpec): ScheduledDef['schedule'] {
  if (typeof schedule === 'string') schedule = { pattern: schedule };
  if (typeof schedule === 'object' && schedule !== null) {
    if ('every' in schedule) {
      const every = schedule.every;
      if (typeof every === 'number' && Number.isInteger(every) && every > 0) return { every };
      throw new TypeError(
        `@Scheduled: every must be a positive integer of ms, got ${String(every)}`,
      );
    }
    if ('pattern' in schedule && typeof schedule.pattern === 'string' && schedule.pattern.trim())
      return { pattern: schedule.pattern };
  }
  throw new TypeError(
    `@Scheduled: expected a cron pattern, { pattern } or { every: ms }, got ${JSON.stringify(schedule)}`,
  );
}

/**
 * Record a method decorator's entry. Static and #private methods are refused: handlers are
 * called by name on an instance, so they would boot and then fail every job. An override that
 * is decorated again replaces the parent's entries for that method (it is looked up on the
 * instance, so keeping both would run it twice); entries stacked on one class all stay.
 */
function addDef<T extends { key: string | symbol; owner: object }>(
  decorator: string,
  ctx: Pick<ClassMethodDecoratorContext, 'static' | 'private' | 'name' | 'metadata'>,
  key: symbol,
  def: T,
): void {
  if (ctx.static || ctx.private)
    throw new TypeError(
      `${decorator} can't be used on ${ctx.static ? 'static' : 'private'} method ${String(ctx.name)}: ` +
        'handlers are public instance methods',
    );
  const defs = ownList<T>(ctx.metadata, key);
  for (let i = defs.length - 1; i >= 0; i--) {
    const d = defs[i]!;
    if (d.key === ctx.name && d.owner !== ctx.metadata) defs.splice(i, 1);
  }
  defs.push(def);
}

// ---- readers ----

function own<T>(target: Function, key: symbol): T | undefined {
  const meta = target[Symbol.metadata];
  // Class-level marks are not inherited: a subclass of a processor is not a second processor.
  return meta && Object.hasOwn(meta, key) ? (meta[key] as T) : undefined;
}

function list<T>(target: Function, key: symbol): T[] {
  const meta = target[Symbol.metadata];
  return (meta?.[key] as T[] | undefined) ?? [];
}

export const getProcessor = (t: Function) => own<ProcessorDef>(t, PROCESSOR);
export const getProcessMethods = (t: Function) => list<ProcessDef>(t, PROCESS);
export const getWorkerEvents = (t: Function) => list<WorkerEventDef>(t, WORKER_EVENTS);
export const getEventsListener = (t: Function) => own<EventsListenerDef>(t, EVENTS_LISTENER);
export const getQueueEvents = (t: Function) => list<QueueEventDef>(t, QUEUE_EVENTS);
export const getScheduled = (t: Function) => list<ScheduledDef>(t, SCHEDULED);
