import type { ProcessorDef, ScheduledDef } from './interfaces/decorator-metadata.interface';
import type { QueueHost } from './interfaces/queue-host.interface';
import type { Closable, Running, Target } from './interfaces/queue-runtime.interface';
import { planListener } from './queue-events-runner';
import {
  getEventsListener,
  getProcessor,
  getScheduled,
  getWorkerEvents,
} from './queue-metadata.accessor';
import { CLOSE_GRACE } from './queue.constants';
import { planSchedules, prune } from './scheduler';
import { within } from './utils/within.util';
import { planProcessor } from './worker-runner';

export async function discoverAndStart(host: QueueHost): Promise<void> {
  const processors: Array<Target & { def: ProcessorDef }> = [];
  const listeners: Array<Target & { instance: object }> = [];
  const scheduled: Array<Target & { def: ScheduledDef }> = [];
  // One entry per class: a provider listed in two modules is two instances of one class,
  // and would otherwise open two listeners or declare its schedulers twice.
  const seenClasses = new Set<Function>();
  const seen = new Set<object>();

  for (const mod of host.moduleRef.container.modules) {
    for (const { cls, reason } of mod.nonSingletons()) {
      if (seenClasses.has(cls)) continue;

      seenClasses.add(cls);
      const listener = getEventsListener(cls);

      if (listener)
        throw new Error(
          `@QueueEventsListener('${listener.queue}') on ${cls.name}, but ${cls.name} is ${reason}. ` +
            'Queue event listeners need a singleton: move the listener to a class without request-scoped dependencies',
        );

      const def = getProcessor(cls);

      if (def) {
        const event = getWorkerEvents(cls)[0];

        if (event)
          throw new Error(
            `@OnWorkerEvent('${event.event}') on ${cls.name}.${String(event.key)}, but ${cls.name} is ${reason}, ` +
              'so it has no long-lived instance to receive worker events. Move the listener to a singleton ' +
              '(e.g. a @QueueEventsListener class)',
          );

        processors.push({ cls, mod, instance: undefined, def });
      }

      for (const s of getScheduled(cls)) scheduled.push({ cls, mod, instance: undefined, def: s });
    }

    for (const instance of mod.instances()) {
      if (typeof instance !== 'object' || instance === null || seen.has(instance)) continue;

      seen.add(instance);
      const ctor: unknown = instance.constructor;

      // A useValue object may have no constructor (Object.create(null)).
      if (typeof ctor !== 'function' || seenClasses.has(ctor)) continue;

      const def = getProcessor(ctor);
      const listener = getEventsListener(ctor);
      const schedules = getScheduled(ctor);

      if (!def && !listener && schedules.length === 0) continue;

      seenClasses.add(ctor);

      if (def) processors.push({ cls: ctor, mod, instance, def });

      if (listener) listeners.push({ cls: ctor, mod, instance });

      for (const s of schedules) scheduled.push({ cls: ctor, mod, instance, def: s });
    }
  }

  // Plan everything first, so a mistake fails boot before any worker starts.
  const workerPlans = processors.map((p) => planProcessor(host, p, processors));
  const listenerPlans = listeners.map((l) => planListener(host, l));
  const schedulePlans = planSchedules(host, scheduled);

  const queuesBefore = new Set(host.state.queues.keys());

  try {
    for (const plan of workerPlans) plan();

    for (const plan of listenerPlans) await plan();

    for (const plan of schedulePlans) await plan();

    for (const config of host.configs()) if (config.scheduler.prune) await prune(host, config);
  } catch (error) {
    // Nothing runs before register() succeeds, so undo everything it made, including the
    // scheduler queues: a retried register() starts clean.
    const made: Array<Running<Closable>> = [
      ...host.state.workers.values(),
      ...host.state.listeners,
    ];

    host.state.workers.clear();
    host.state.listeners.length = 0;
    host.state.scheduled.clear();

    for (const r of made) {
      await within(r.component.close(true), CLOSE_GRACE);
      r.disconnect();
    }

    for (const name of host.state.queues.keys())
      if (!queuesBefore.has(name)) await host.dropQueue(name);

    throw error;
  }

  for (const { component } of host.state.workers.values()) {
    component.run().catch((error: unknown) => {
      host.logger().error(`worker for "${component.name}" stopped`, error);
    });
  }
}
