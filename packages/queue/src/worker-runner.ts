import { jobCarrier } from './utils/job-context.util';
import { instrumentationOf, observe } from '@bunavel/core/internal';
import type { Job, QueueOptions } from 'bullmq';
import { UnrecoverableError, Worker } from './utils/peers';
import type { ProcessorDef } from './interfaces/decorator-metadata.interface';
import type { JobSchemas } from './interfaces/queue-definition.interface';
import type { QueueHost } from './interfaces/queue-host.interface';
import type { RunningWorker, Target } from './interfaces/queue-runtime.interface';
import { invoke } from './job-invoker';
import { getProcessMethods, getWorkerEvents } from './queue-metadata.accessor';
import type { Args } from './queue.types';
import { deferUnknown, endPutBack } from './unknown-jobs';
import { construct } from './utils/construct.util';
import { formatIssues } from './utils/format-issues.util';
import { track } from './utils/track.util';

/** Validates a @Processor class and returns a function that creates its (stopped) worker. */
export function planProcessor(
  host: QueueHost,
  p: Target & { def: ProcessorDef },
  all: Array<Target & { def: ProcessorDef }>,
): () => RunningWorker {
  const { cls, def } = p;
  const where = `@Processor('${def.queue}') on ${cls.name}`;
  const entry = host.state.queues.get(def.queue);

  if (!entry)
    throw new Error(
      `${where}: no queue named "${def.queue}" is registered. Add QueueModule.registerQueue({ name: '${def.queue}' }).`,
    );

  const other = all.find((o) => o !== p && o.def.queue === def.queue);

  if (other)
    throw new Error(
      `${where}: ${other.cls.name} already processes "${def.queue}". One @Processor per queue: ` +
        'its worker takes every job name, so a second one would fail jobs it has no handler for',
    );

  const handlers = new Map<string, string | symbol>();

  for (const m of getProcessMethods(cls)) {
    if (handlers.has(m.name) && handlers.get(m.name) !== m.key)
      throw new Error(`${where}: two @Process('${m.name}') methods`);

    handlers.set(m.name, m.key);
  }

  const proto = (cls as { prototype: Record<string | symbol, unknown> }).prototype;
  const fallback = typeof proto.process === 'function';

  if (handlers.size === 0 && !fallback)
    throw new Error(`${where}: add a process(job) method or @Process(name) methods`);

  if (entry.jobs) {
    for (const name of handlers.keys()) {
      if (!Object.hasOwn(entry.jobs, name))
        throw new Error(
          `${where}: @Process('${name}') is not a job of queue "${def.queue}" (its jobs: ${Object.keys(entry.jobs).join(', ')})`,
        );
    }
  }

  const config = entry.config;
  const handled = [...handlers.keys()];
  const inflight = new Set<Promise<unknown>>();

  const handle = async (...args: Args): Promise<unknown> => {
    const [job, token] = args;
    const jobs = host.state.queues.get(def.queue)?.jobs;

    // An unknown name may come from a newer producer during a deploy: put it back for a
    // worker that knows it. Invalid data for a known name fails for good.
    if (jobs && !Object.hasOwn(jobs, job.name))
      return deferUnknown(
        host,
        job,
        token,
        entry.queue,
        config,
        `Job "${job.name}" (id ${job.id}) is not a job of queue "${def.queue}" (its jobs: ${Object.keys(jobs).join(', ')})`,
      );

    const key = handlers.get(job.name) ?? (fallback ? 'process' : undefined);

    if (key === undefined)
      return deferUnknown(
        host,
        job,
        token,
        entry.queue,
        config,
        `No handler for job "${job.name}" (id ${job.id}) on queue "${def.queue}": ` +
          `${cls.name} handles ${handled.join(', ')} and has no process(job) method`,
      );

    await endPutBack(job);

    if (jobs) await validate(job, def.queue, jobs);

    return observe(
      instrumentationOf(host.moduleRef),
      () => ({
        kind: 'consumer',
        op: 'job',
        name: `${def.queue}/${job.name}`,
        root: true,
        carrier: jobCarrier(job),
        attributes: {
          'messaging.system': 'bullmq',
          'messaging.destination.name': def.queue,
          'messaging.operation.type': 'process',
          'messaging.message.id': job.id,
          'bunavel.job.name': job.name,
          'bunavel.job.attempt': job.attemptsMade + 1,
        },
      }),
      () => invoke(p, key, args),
      undefined,
      (error) => (isControlFlow(error) ? { outcome: 'deferred' } : undefined),
    );
  };

  const run = track(inflight, handle);

  return () => {
    const { client, ...workerOptions } = def.options;
    const opened = host.connect(config, 'worker', client ?? entry.client);
    const opts = {
      ...workerOptions,
      prefix: entry.prefix,
      connection: opened.connection as QueueOptions['connection'],
      autorun: false,
    };
    const worker = construct(
      config,
      () => new Worker(def.queue, run, opts),
      (factory) => new Worker(def.queue, run, opts, factory),
    );
    const events = getWorkerEvents(cls);

    if (!events.some((e) => e.event === 'error'))
      worker.on('error', (error) =>
        host.logger(config).error(`worker for "${def.queue}" error`, error),
      );

    if (p.instance) {
      for (const e of events) {
        const fn = (p.instance as Record<string | symbol, unknown>)[e.key];

        if (typeof fn !== 'function') continue;

        worker.on(e.event, (...a: unknown[]) =>
          host.safely(config, `${cls.name}.${String(e.key)}`, () =>
            Reflect.apply(fn, p.instance, a),
          ),
        );
      }
    }

    const running = { component: worker, disconnect: opened.close, config, inflight };

    host.state.workers.set(def.queue, running);

    return running;
  };
}

async function validate(job: Job, queue: string, jobs: JobSchemas): Promise<void> {
  const result = await jobs[job.name]!['~standard'].validate(job.data);

  if (result.issues)
    throw new UnrecoverableError(
      `Invalid data for job "${job.name}" (id ${job.id}) on queue "${queue}": ${formatIssues(result.issues)}`,
    );

  job.data = result.value;
}

/** BullMQ's errors that move a job (delayed, waiting for children, rate-limited), not failures. */
const CONTROL_FLOW = new Set([
  'DelayedError',
  'RateLimitError',
  'WaitingChildrenError',
  'WaitingError',
]);

function isControlFlow(error: unknown): boolean {
  return error instanceof Error && CONTROL_FLOW.has(error.name);
}
