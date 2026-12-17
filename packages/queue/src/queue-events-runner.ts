import type { QueueOptions } from 'bullmq';
import { QueueEvents } from './utils/peers';
import type { QueueHost } from './interfaces/queue-host.interface';
import type { Running, Target } from './interfaces/queue-runtime.interface';
import { getEventsListener, getQueueEvents } from './queue-metadata.accessor';
import { construct } from './utils/construct.util';

export function planListener(
  host: QueueHost,
  l: Target & { instance: object },
): () => Promise<Running<QueueEvents>> {
  const def = getEventsListener(l.cls)!;
  const where = `@QueueEventsListener('${def.queue}') on ${l.cls.name}`;
  const entry = host.state.queues.get(def.queue);
  const { client, configKey, prefix, ...options } = def.options;
  const config = entry ? entry.config : host.config(configKey, where);

  return async () => {
    const opened = host.connect(config, 'events', client);
    const opts = {
      ...options,
      prefix: prefix ?? entry?.prefix ?? config.prefix,
      connection: opened.connection as QueueOptions['connection'],
      autorun: false,
    };
    const events = construct(
      config,
      () => new QueueEvents(def.queue, opts),
      (factory) => new QueueEvents(def.queue, opts, factory),
    );
    const handlers = getQueueEvents(l.cls);

    if (!handlers.some((h) => h.event === 'error'))
      events.on('error', (error) =>
        host.logger(config).error(`queue events for "${def.queue}" error`, error),
      );

    for (const h of handlers) {
      const fn = (l.instance as Record<string | symbol, unknown>)[h.key];

      if (typeof fn !== 'function') continue;

      events.on(h.event, (...a: unknown[]) =>
        host.safely(config, `${l.cls.name}.${String(h.key)}`, () =>
          Reflect.apply(fn, l.instance, a),
        ),
      );
    }

    const running = { component: events, disconnect: opened.close };

    host.state.listeners.push(running);
    events.run().catch((error: unknown) => {
      host.logger(config).error(`queue events for "${def.queue}" stopped`, error);
    });
    await events.waitUntilReady();

    return running;
  };
}
