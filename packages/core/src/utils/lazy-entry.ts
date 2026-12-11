import type { Class } from '../core.types';
import type { LazyModuleSource } from '../interfaces/lazy-module.interface';
import type { DynamicModule } from '../interfaces/module-options.interface';
import { getModuleOptions } from './get-module-options';
import { isDynamicModule } from './is-dynamic-module';

/** The module a lazy load names: the loader's result, or the module given directly. */
export async function lazyEntry(source: LazyModuleSource): Promise<Class | DynamicModule> {
  let value: unknown = source;

  // A module class is a function too: only call what isn't one.
  if (typeof value === 'function' && !getModuleOptions(value as Class))
    value = await (value as () => unknown)();

  value = await value;

  if (isDynamicModule(value) || (typeof value === 'function' && getModuleOptions(value as Class)))
    return value as Class | DynamicModule;

  const what =
    typeof value === 'function'
      ? `${value.name || 'a class'}, which has no @Module()`
      : typeof value === 'object' && value !== null
        ? 'an object that is not a module (the import itself? pick the class: .then((m) => m.ReportsModule))'
        : String(value);

  throw new TypeError(`LazyModuleLoader.load(): expected a module, got ${what}`);
}
