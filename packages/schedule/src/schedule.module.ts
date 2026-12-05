import { inject, ModuleRef } from '@bunavel/core';
import { Module, type DynamicModule } from '@bunavel/core';
import { getScheduled } from './decorators';
import { SchedulerRegistry, type ScheduleLogger } from './registry';

/** Finds @Cron/@Interval/@Timeout methods on every provider and controller, then starts them. */
export class ScheduleExplorer {
  private readonly moduleRef = inject(ModuleRef);
  private readonly registry = inject(SchedulerRegistry);

  // Like @nestjs/schedule: start after every module has initialized.
  onApplicationBootstrap(): void {
    const seen = new Set<object>();
    const started = [];
    for (const mod of this.moduleRef.container.modules) {
      // A job needs one long-lived instance: fail boot rather than silently never run it.
      for (const { cls, reason } of mod.nonSingletons()) {
        const def = getScheduled(cls)[0];
        if (def) {
          throw new Error(
            `${cls.name}.${String(def.key)} is a scheduled job, but ${cls.name} is ${reason}. ` +
              'Scheduled jobs need a singleton: move the job to a class without request-scoped dependencies',
          );
        }
      }
      for (const instance of mod.instances()) {
        if (typeof instance !== 'object' || instance === null || seen.has(instance)) continue;
        seen.add(instance);
        const ctor: unknown = instance.constructor;
        // A useValue object may have no constructor (Object.create(null)).
        if (typeof ctor !== 'function') continue;
        for (const def of getScheduled(ctor)) {
          const method = (instance as Record<string | symbol, unknown>)[def.key];
          if (typeof method !== 'function') continue;
          const fn = () => (method as () => unknown).call(instance);
          const name = def.options.name ?? `${ctor.name}.${String(def.key)}`;
          const job =
            def.kind === 'cron'
              ? this.registry.addCron(name, def.expression, fn, { timeZone: def.options.timeZone })
              : def.kind === 'interval'
                ? this.registry.addInterval(name, def.ms, fn)
                : this.registry.addTimeout(name, def.ms, fn);
          started.push({ job, runOnInit: def.kind === 'cron' && def.options.runOnInit === true });
        }
      }
    }
    // All jobs are validated before any start, so a bad expression fails boot cleanly.
    for (const { job, runOnInit } of started) {
      job.start();
      if (runOnInit) void job.run();
    }
  }
}

export interface ScheduleModuleOptions {
  logger?: ScheduleLogger;
  /** Max ms to wait on shutdown for jobs that are mid-run. Default 10_000. */
  shutdownTimeout?: number;
}

@Module({})
export class ScheduleModule {
  static forRoot(options: ScheduleModuleOptions = {}): DynamicModule {
    return {
      module: ScheduleModule,
      global: true,
      providers: [
        {
          provide: SchedulerRegistry,
          useFactory: () => {
            const registry = new SchedulerRegistry();
            if (options.logger) registry.logger = options.logger;
            if (options.shutdownTimeout !== undefined)
              registry.shutdownTimeout = options.shutdownTimeout;
            return registry;
          },
        },
        ScheduleExplorer,
      ],
      exports: [SchedulerRegistry],
    };
  }
}
