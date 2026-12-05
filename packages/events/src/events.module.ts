import { inject, Module, ModuleRef, type DynamicModule } from '@bunavel/core';
import { getEventListeners } from './decorators';
import { BEFORE_EMIT, EventEmitter, type EventEmitterOptions } from './emitter';

/**
 * Finds @OnEvent methods on every singleton provider and controller (and on guards,
 * interceptors and filters built for routes) and registers them on the app's
 * EventEmitter.
 *
 * Every provider and controller exists before the first onModuleInit hook runs, so
 * their listeners are registered in this class's onModuleInit. Route enhancers are
 * built later, by app.init(), before onApplicationBootstrap; this class explores
 * again in its onApplicationBootstrap. Until then, every emit() first registers
 * listeners of anything built since the last look, so an event emitted from any
 * onModuleInit or onApplicationBootstrap hook reaches every listener: no readiness
 * watcher needed.
 */
export class EventsExplorer {
  private readonly moduleRef = inject(ModuleRef);
  private readonly emitter = inject(EventEmitter);
  private readonly seen = new WeakSet<object>();
  /** container.instantiated.length at the last exploration. */
  private explored = -1;

  constructor() {
    this.emitter[BEFORE_EMIT] = () => {
      // Cheap check per emit until bootstrap: only explore when something new was built.
      if (this.moduleRef.container.instantiated.length !== this.explored) this.explore();
    };
  }

  onModuleInit(): void {
    this.explore();
  }

  onApplicationBootstrap(): void {
    this.explore();
    this.emitter[BEFORE_EMIT] = undefined;
  }

  /** Registers listeners of instances not seen yet. Safe to call more than once. */
  explore(): void {
    const container = this.moduleRef.container;
    this.explored = container.instantiated.length;
    const modules = container.modules;
    // A listener needs one long-lived instance: fail boot rather than silently never call it.
    for (const mod of modules) {
      for (const { cls, reason } of mod.nonSingletons()) {
        const def = getEventListeners(cls)[0];
        if (def) {
          throw new Error(
            `@OnEvent on ${cls.name}.${String(def.key)}, but ${cls.name} is ${reason}. ` +
              'Event listeners need a singleton: move the listener to a class without request-scoped dependencies',
          );
        }
      }
    }
    for (const mod of modules) {
      for (const instance of mod.instances()) {
        if (typeof instance !== 'object' || instance === null || this.seen.has(instance)) continue;
        this.seen.add(instance);
        const ctor: unknown = instance.constructor;
        // A useValue object may have no constructor (Object.create(null)).
        if (typeof ctor !== 'function') continue;
        for (const def of getEventListeners(ctor)) {
          const method = (instance as Record<string | symbol, unknown>)[def.key];
          if (typeof method !== 'function') continue;
          this.emitter.on(
            def.events,
            (payload: unknown, event: string | symbol): unknown =>
              Reflect.apply(method, instance, [payload, event]),
            { ...def.options, name: `${ctor.name}.${String(def.key)}` },
          );
        }
      }
    }
  }
}

export type EventsModuleOptions = EventEmitterOptions;

@Module({})
export class EventsModule {
  /** Global: `inject(EventEmitter)` anywhere, and `@OnEvent` on any singleton. */
  static forRoot(options: EventsModuleOptions = {}): DynamicModule {
    return {
      module: EventsModule,
      global: true,
      providers: [
        { provide: EventEmitter, useFactory: () => new EventEmitter(options) },
        EventsExplorer,
      ],
      exports: [EventEmitter],
    };
  }
}
