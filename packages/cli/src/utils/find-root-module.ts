import type { Class } from '@bunavel/core';
import { getModuleOptions } from '@bunavel/core/internal';

const isModule = (value: unknown): value is Class =>
  typeof value === 'function' && getModuleOptions(value as Class) !== undefined;

/**
 * The root module among a file's exports: `AppModule`, else the default export, else the only
 * exported `@Module()` class. Throws, naming the candidates, when there is none or several.
 */
export function findRootModule(exports: Record<string, unknown>, file: string): Class {
  if (isModule(exports.AppModule)) return exports.AppModule;

  if (isModule(exports.default)) return exports.default;

  const modules = Object.entries(exports).filter(([, v]) => isModule(v));

  if (modules.length === 1) return modules[0]![1] as Class;

  if (modules.length === 0)
    throw new Error(
      `${file} exports no @Module() class: export the root module (AppModule, or a default export)`,
    );

  throw new Error(
    `${file} exports several modules (${modules.map(([k]) => k).join(', ')}): name the root one AppModule or export it as default`,
  );
}
