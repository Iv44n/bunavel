import type { ModuleRef } from '@bunavel/core';
import { bindings } from './decorators/lock-method.wrapper';
import { Election } from './election';
import type { LeaderHooks } from './interfaces/leader-hooks.interface';
import type { LocksLogger } from './interfaces/locks-logger.interface';
import type { DecoratedRunner } from './interfaces/method-plan.interface';
import type { Lock } from './lock';
import { getLeader } from './utils/get-leader';
import { getLockedMethods } from './utils/get-locked-methods';

/** @internal What discovery needs from the Locks service that runs it. */
export interface LocksExplorerHost {
  /** The Locks service: runs the decorated methods of the instances it binds. */
  readonly runner: DecoratedRunner;
  /** Instances already visited (discovery runs at onModuleInit and again at bootstrap). */
  readonly seen: WeakSet<object>;
  /** Where the @LeaderElection providers' campaigns go. */
  readonly elections: Election[];
  readonly ttl: number;
  readonly shutdownTimeout: number;
  readonly logger: LocksLogger;
  tryAcquire(key: string, ttl: number): Promise<Lock | null>;
}

/**
 * Bind every lock-decorated singleton of the app to its Locks service, and set up an
 * election for each @LeaderElection provider.
 */
export function exploreLocks(
  host: LocksExplorerHost,
  modules: ModuleRef['container']['modules'],
): void {
  // Decorated methods and leaders need one long-lived instance: fail boot rather than
  // leave them unbound.
  for (const mod of modules) {
    for (const { cls, reason } of mod.nonSingletons()) {
      const method = getLockedMethods(cls)[0];
      const leader = getLeader(cls);

      if (method || leader) {
        const what = method
          ? `${cls.name}.${String(method.key)} is lock-decorated`
          : `${cls.name} has @LeaderElection`;

        throw new Error(
          `${what}, but ${cls.name} is ${reason}. Locks need a singleton: move it to a class without request-scoped dependencies`,
        );
      }
    }
  }

  for (const mod of modules) {
    for (const instance of mod.instances()) {
      if (typeof instance !== 'object' || instance === null || host.seen.has(instance)) continue;

      host.seen.add(instance);
      const ctor: unknown = instance.constructor;

      // A useValue object may have no constructor (Object.create(null)).
      if (typeof ctor !== 'function') continue;

      const leader = getLeader(ctor);

      if (getLockedMethods(ctor).length === 0 && !leader) continue;

      const bound = bindings.get(instance);

      if (bound && bound !== host.runner)
        throw new Error(
          `${ctor.name}: this object is already a provider of another app's LocksModule; give each app its own instance`,
        );

      bindings.set(instance, host.runner);

      if (leader) {
        host.elections.push(
          new Election(
            (key, ttl) => host.tryAcquire(key, ttl),
            instance as LeaderHooks,
            ctor.name,
            leader.key,
            leader.ttl ?? host.ttl,
            host.shutdownTimeout,
            host.logger,
          ),
        );
      }
    }
  }
}
