import { DiscoveryService, inject, type InstanceWrapper, Scope } from '@bunavel/core';
import { getScheduled } from './decorators/scheduled.decorator';
import { SCHEDULED } from './schedule.constants';
import { SchedulerRegistry } from './scheduler.registry';

/** Why a class holding a job has no single instance, for the boot error. */
function lifetime(wrapper: InstanceWrapper): string {
  if (wrapper.scope === Scope.TRANSIENT) return 'transient';

  const chain = wrapper.requestChain;

  return chain ? `request-scoped (it injects ${chain.join(' → ')})` : 'request-scoped';
}

/**
 * Finds @Cron/@Interval/@Timeout methods on every provider and controller (and on module
 * classes and enhancers built at boot), then starts those that are enabled.
 */
export class ScheduleExplorer {
  private readonly discovery = inject(DiscoveryService);
  private readonly registry = inject(SchedulerRegistry);

  // Start after every module has initialized.
  onApplicationBootstrap(): void {
    const found = [
      // Module classes and enhancers (a guard) built at boot can hold jobs too.
      ...this.discovery.getProviders({
        metadataKey: SCHEDULED,
        includeModuleClasses: true,
        includeEnhancers: true,
      }),
      ...this.discovery.getControllers({ metadataKey: SCHEDULED }),
    ];
    const jobs = [];

    for (const wrapper of found) {
      const cls = wrapper.metatype!;
      const instance = wrapper.instance;

      if (wrapper.scope !== Scope.DEFAULT) {
        // A job needs one long-lived instance: fail boot rather than silently never run it.
        const def = getScheduled(cls)[0]!;
        const fix =
          wrapper.scope === Scope.TRANSIENT
            ? 'move the job to a singleton class (not Scope.TRANSIENT)'
            : 'move the job to a class without request-scoped dependencies';

        throw new Error(
          `${cls.name}.${String(def.key)} is a scheduled job, but ${cls.name} is ${lifetime(wrapper)}. ` +
            `Scheduled jobs need a singleton: ${fix}`,
        );
      }

      if (typeof instance !== 'object' || instance === null) continue;

      for (const def of getScheduled(cls)) {
        const method = (instance as Record<string | symbol, unknown>)[def.key];

        if (typeof method !== 'function') continue;

        const fn = () => (method as () => unknown).call(instance);
        const name = def.options.name ?? `${cls.name}.${String(def.key)}`;
        const job =
          def.kind === 'cron'
            ? this.registry.addCron(name, def.expression, fn, { timeZone: def.options.timeZone })
            : def.kind === 'interval'
              ? this.registry.addInterval(name, def.ms, fn)
              : this.registry.addDeclaredTimeout(name, def.ms, fn);

        jobs.push({
          job,
          enabled: def.options.enabled !== false,
          runOnInit: def.kind === 'cron' && def.options.runOnInit === true,
        });
      }
    }

    // All jobs are validated before any start, so a bad expression fails boot cleanly.
    for (const { job, enabled, runOnInit } of jobs) {
      if (!enabled) continue;

      job.start();

      if (runOnInit) void job.run();
    }
  }
}
