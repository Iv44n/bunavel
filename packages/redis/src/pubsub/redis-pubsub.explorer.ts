import { inject, ModuleRef } from '@bunavel/core';
import type { ListenerDef } from '../interfaces/listener-def.interface';
import type { RedisMessageHandler } from '../redis.types';
import { getListeners } from '../utils/get-listeners';
import { pubsubTokenFor } from '../utils/pubsub-token-for';
import type { RedisPubSub } from './redis-pubsub';

// Every RedisModule registration adds an explorer; only the first per app does the work.
const explored = new WeakSet<object>();

/** Finds @OnRedisMessage methods on every provider and controller and subscribes them. */
export class RedisPubSubExplorer {
  private readonly moduleRef = inject(ModuleRef);

  async onApplicationBootstrap(): Promise<void> {
    const container = this.moduleRef.container;

    if (explored.has(container)) return;

    const seen = new Set<object>();
    const plan: Array<{ pubsub: RedisPubSub; def: ListenerDef; fn: RedisMessageHandler }> = [];

    // Resolve every connection first, so a bad name fails boot before anything subscribes.
    for (const mod of container.modules) {
      // A listener needs one long-lived instance: fail boot rather than silently never subscribe.
      for (const { cls, reason } of mod.nonSingletons()) {
        const def = getListeners(cls)[0];

        if (def) {
          throw new Error(
            `@OnRedisMessage on ${cls.name}.${String(def.key)}, but ${cls.name} is ${reason}. ` +
              'Message listeners need a singleton: move the listener to a class without request-scoped dependencies',
          );
        }
      }

      for (const instance of mod.instances()) {
        if (typeof instance !== 'object' || instance === null || seen.has(instance)) continue;

        seen.add(instance);
        const ctor: unknown = instance.constructor;

        // A useValue object may have no constructor (Object.create(null)).
        if (typeof ctor !== 'function') continue;

        for (const def of getListeners(ctor)) {
          const method = (instance as Record<string | symbol, unknown>)[def.key];

          if (typeof method !== 'function') continue;

          const name = def.options.connection;
          const pubsub = this.moduleRef.get(pubsubTokenFor(name), { optional: true });

          if (!pubsub)
            throw new Error(
              `@OnRedisMessage on ${ctor.name}.${String(def.key)}: ` +
                (name
                  ? `no Redis connection named "${name}". Register it with RedisModule.forRoot({ name }).`
                  : 'no default Redis connection. Register it with RedisModule.forRoot().'),
            );

          const fn = (value: unknown, channel: string): unknown =>
            Reflect.apply(method, instance, [value, channel]);

          plan.push({ pubsub, def, fn });
        }
      }
    }

    const results = await Promise.allSettled(
      plan.map(({ pubsub, def, fn }) =>
        def.options.json
          ? pubsub.subscribeJson(def.channels, fn)
          : pubsub.subscribe(def.channels, fn),
      ),
    );
    const failed = results.find((r) => r.status === 'rejected');

    if (failed) {
      // Undo the ones that worked, so a retried init() starts clean.
      await Promise.allSettled(
        results.flatMap((r) => (r.status === 'fulfilled' ? [r.value()] : [])),
      );
      throw failed.reason;
    }

    // Only after success, so a retried init() after a failure subscribes again.
    explored.add(container);
  }
}
