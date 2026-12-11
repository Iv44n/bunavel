import type { ModuleRef } from '@bunavel/core';
import type { InngestFunction } from 'inngest';
import type { Inngest } from './inngest.client';
import type { InngestModuleOptions } from './interfaces/inngest-module-options.interface';
import { getInngestFunctions } from './utils/get-inngest-functions';

/**
 * The functions an app serves: the `functions` option, then every `@InngestFunction`
 * method of its singleton providers, created on `client`. Throws on a duplicate id, an
 * entry that isn't an Inngest function, or a decorated class that isn't a singleton.
 */
export function collectFunctions(
  options: InngestModuleOptions,
  modules: ModuleRef['container']['modules'],
  client: Inngest,
): InngestFunction.Any[] {
  const owners = new Map<string, string>();
  const functions: InngestFunction.Any[] = [];

  const add = (fn: InngestFunction.Any, owner: string) => {
    const id = fn.opts.id;
    const previous = owners.get(id);

    if (previous !== undefined)
      throw new Error(
        `Duplicate Inngest function id "${id}": ${previous} and ${owner}. Function ids must be unique within an app`,
      );

    owners.set(id, owner);
    functions.push(fn);
  };

  (options.functions ?? []).forEach((fn, i) => {
    if (!fn || typeof fn.opts?.id !== 'string')
      throw new Error(
        `InngestModule: functions[${i}] is not an Inngest function (make it with inngest.createFunction())`,
      );

    add(fn, `functions[${i}]`);
  });

  const seen = new Set<object>();

  for (const mod of modules) {
    // A function needs one long-lived instance: fail boot rather than silently never serve it.
    for (const { cls, reason } of mod.nonSingletons()) {
      const def = getInngestFunctions(cls)[0];

      if (def)
        throw new Error(
          `@InngestFunction('${def.config.id}') on ${cls.name}.${String(def.key)}, but ${cls.name} is ${reason}. ` +
            'Inngest functions need a singleton: move the function to a class without request-scoped dependencies',
        );
    }

    for (const instance of mod.instances()) {
      if (typeof instance !== 'object' || instance === null || seen.has(instance)) continue;

      seen.add(instance);
      const ctor = (instance as { constructor?: unknown }).constructor;

      // Null-prototype values (a module namespace as useValue) have no constructor.
      if (typeof ctor !== 'function') continue;

      for (const def of getInngestFunctions(ctor)) {
        const method = (instance as Record<string | symbol, unknown>)[def.key];

        if (typeof method !== 'function') continue;

        const owner = `${ctor.name}.${String(def.key)}`;
        // Check before createFunction(), which would quietly replace the earlier definition.
        const previous = owners.get(def.config.id);

        if (previous !== undefined)
          throw new Error(
            `Duplicate Inngest function id "${def.config.id}": ${previous} and ${owner}. Function ids must be unique within an app`,
          );

        // Triggers may be a readonly tuple (from `const` inference); the SDK only reads them.
        let config = def.config as Parameters<Inngest['createFunction']>[0];
        // onFailure gets the provider as `this` too, so it can use injected services.
        const onFailure: unknown = config.onFailure;

        if (typeof onFailure === 'function')
          config = {
            ...config,
            onFailure: (ctx: unknown) => Reflect.apply(onFailure, instance, [ctx]),
          } as typeof config;

        const fn = client.createFunction(config, (ctx: unknown) =>
          Reflect.apply(method, instance, [ctx]),
        ) as unknown as InngestFunction.Any;

        add(fn, owner);
      }
    }
  }

  return functions;
}
