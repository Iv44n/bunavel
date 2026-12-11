import { inject, ModuleRef } from '@bunavel/core';
import { getOutboxHandlers } from './decorators/on-outbox-message.decorator';
import type { BoundHandler, OutboxHandlerContext } from './interfaces/outbox-handler.interface';

/**
 * Finds `@OnOutboxMessage` methods on every singleton provider and controller. Runs at
 * onModuleInit (every provider exists by then) and again at onApplicationBootstrap (for
 * classes built by app.init()), before the relay starts.
 */
export class OutboxExplorer {
  private readonly moduleRef = inject(ModuleRef);
  private readonly seen = new WeakSet<object>();
  private readonly byTopic = new Map<string, BoundHandler[]>();

  /** The handlers of a topic (empty when none). */
  handlers(topic: string): readonly BoundHandler[] {
    return this.byTopic.get(topic) ?? [];
  }

  has(topic: string): boolean {
    return this.byTopic.has(topic);
  }

  onModuleInit(): void {
    this.explore();
  }

  onApplicationBootstrap(): void {
    this.explore();
  }

  /** Bind handlers of instances not seen yet. Safe to call more than once. */
  explore(): void {
    const modules = this.moduleRef.container.modules;

    // A handler needs one long-lived instance: fail boot rather than silently never call it.
    for (const mod of modules) {
      for (const { cls, reason } of mod.nonSingletons()) {
        const def = getOutboxHandlers(cls)[0];

        if (def)
          throw new Error(
            `@OnOutboxMessage on ${cls.name}.${String(def.key)}, but ${cls.name} is ${reason}. ` +
              'Outbox handlers need a singleton: move the handler to a class without request-scoped dependencies',
          );
      }
    }

    for (const mod of modules) {
      for (const instance of mod.instances()) {
        if (typeof instance !== 'object' || instance === null || this.seen.has(instance)) continue;

        this.seen.add(instance);
        const ctor: unknown = instance.constructor;

        // A useValue object may have no constructor (Object.create(null)).
        if (typeof ctor !== 'function') continue;

        for (const def of getOutboxHandlers(ctor)) {
          const method = (instance as Record<string | symbol, unknown>)[def.key];

          if (typeof method !== 'function') continue;

          const list = this.byTopic.get(def.topic) ?? [];
          const clash = list.find((h) => h.consumer === def.consumer);

          if (clash)
            throw new Error(
              `@OnOutboxMessage("${def.topic}"): consumer "${def.consumer}" is used by ${clash.name} and ` +
                `${ctor.name}.${String(def.key)}; each handler of a topic needs its own consumer name (its inbox)`,
            );

          list.push({
            topic: def.topic,
            consumer: def.consumer,
            inbox: def.inbox,
            name: `${ctor.name}.${String(def.key)}`,
            run: (payload: unknown, context: OutboxHandlerContext): unknown =>
              Reflect.apply(method, instance, [payload, context]),
          });
          this.byTopic.set(def.topic, list);
        }
      }
    }
  }
}
