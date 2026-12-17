import type { QueueOptions } from 'bullmq';
import { Worker } from './utils/peers';
import type { ScheduledDef } from './interfaces/decorator-metadata.interface';
import type { QueueHost } from './interfaces/queue-host.interface';
import type { Target } from './interfaces/queue-runtime.interface';
import type { ResolvedQueueConfig } from './interfaces/resolved-queue-config.interface';
import { invoke } from './job-invoker';
import type { Args } from './queue.types';
import { deferUnknown, endPutBack } from './unknown-jobs';
import { construct } from './utils/construct.util';
import { sameScheduler } from './utils/same-scheduler.util';
import { track } from './utils/track.util';

/**
 * Groups @Scheduled methods by config. Each config with any gets an internal queue (the
 * config's `scheduler.queue`), one job scheduler per method, and a worker that runs them.
 */
export function planSchedules(
  host: QueueHost,
  scheduled: Array<Target & { def: ScheduledDef }>,
): Array<() => Promise<void>> {
  const byConfig = new Map<ResolvedQueueConfig, Map<string, Target & { def: ScheduledDef }>>();

  for (const s of scheduled) {
    const id = s.def.options.name ?? `${s.cls.name}.${String(s.def.key)}`;
    const where = `@Scheduled on ${s.cls.name}.${String(s.def.key)}`;
    const config = host.config(s.def.options.configKey, where);
    let map = byConfig.get(config);

    if (!map) byConfig.set(config, (map = new Map()));

    const dup = map.get(id);

    if (dup)
      throw new Error(
        `${where}: job scheduler "${id}" is also declared on ${dup.cls.name}.${String(dup.def.key)}. Give one a { name }.`,
      );

    map.set(id, s);
  }

  const plans: Array<() => Promise<void>> = [];

  for (const config of host.configs()) {
    const targets = byConfig.get(config) ?? new Map<string, Target & { def: ScheduledDef }>();
    const queueName = config.scheduler.queue;

    if (host.state.queues.has(queueName) && targets.size > 0)
      throw new Error(
        `@Scheduled: queue "${queueName}" (config "${config.key}") is reserved for scheduled methods, ` +
          'but it is also registered with registerQueue(). Rename one: forRoot({ scheduler: { queue } }).',
      );

    // No queue (and no connection) for a config without @Scheduled methods.
    if (targets.size === 0) continue;

    plans.push(async () => {
      const queue = await host.createQueue({ name: queueName }, config);

      for (const [id, { def }] of targets) {
        const repeat = {
          ...def.schedule,
          ...(def.options.tz !== undefined ? { tz: def.options.tz } : {}),
          ...(def.options.limit !== undefined ? { limit: def.options.limit } : {}),
        };
        const template = { name: id, data: def.options.data, opts: def.options.jobOptions };

        // Unchanged since the last boot (of any instance): leave it, so a restart doesn't
        // reset `limit`'s count or fire `immediately` again.
        if (sameScheduler(await queue.getJobScheduler(id), repeat, template)) continue;

        // An `every` schedule always runs its first job at once: BullMQ ignores `immediately`
        // there (and warns), so it only goes with a cron pattern.
        const immediately = 'pattern' in def.schedule ? def.options.immediately : undefined;

        await queue.upsertJobScheduler(
          id,
          immediately !== undefined ? { ...repeat, immediately } : repeat,
          template,
        );
      }

      host.state.scheduled.set(config.key, new Set(targets.keys()));
      const inflight = new Set<Promise<unknown>>();
      const run = track(inflight, async (...args: Args): Promise<unknown> => {
        const [job, token] = args;
        const target = targets.get(job.name);

        // Another app version (or app) declares it: let an instance that has it run it.
        if (!target)
          return deferUnknown(
            host,
            job,
            token,
            queue,
            config,
            `No @Scheduled method for job scheduler "${job.name}" (id ${job.id}) on "${queueName}" in this process`,
          );

        await endPutBack(job);

        return invoke(target, target.def.key, args);
      });
      const opened = host.connect(config, 'worker');
      const opts = {
        prefix: config.prefix,
        connection: opened.connection as QueueOptions['connection'],
        concurrency: config.scheduler.concurrency,
        autorun: false,
      };
      const worker = construct(
        config,
        () => new Worker(queueName, run, opts),
        (factory) => new Worker(queueName, run, opts, factory),
      );

      worker.on('error', (error) =>
        host.logger(config).error(`worker for "${queueName}" error`, error),
      );
      worker.on('failed', (job, error) =>
        host.logger(config).error(`scheduled job "${job?.name}" failed`, error),
      );
      host.state.workers.set(queueName, {
        component: worker,
        disconnect: opened.close,
        config,
        inflight,
      });
    });
  }

  return plans;
}

export async function prune(host: QueueHost, config: ResolvedQueueConfig): Promise<string[]> {
  const declared = host.state.scheduled.get(config.key) ?? new Set<string>();
  const name = config.scheduler.queue;
  const entry = host.state.queues.get(name);

  // Registered with registerQueue() (allowed while the config has no @Scheduled methods):
  // its job schedulers are the app's own.
  if (entry && !host.state.scheduled.has(config.key))
    throw new Error(
      `QueueRegistry.pruneSchedulers(): "${name}" is a registered queue, not the @Scheduled queue of config "${config.key}"`,
    );

  // No @Scheduled method left in this config: a short-lived queue does the cleanup.
  const queue = entry?.queue ?? (await host.createQueue({ name }, config));

  try {
    const removed: string[] = [];

    for (const s of await queue.getJobSchedulers(0, -1)) {
      if (s.key && !declared.has(s.key)) {
        await queue.removeJobScheduler(s.key);
        removed.push(s.key);
        host
          .logger(config)
          .warn(
            `removed job scheduler "${s.key}" from "${name}": no @Scheduled method declares it`,
          );
      }
    }

    return removed;
  } finally {
    if (!entry) await host.dropQueue(name);
  }
}
