import type { ModuleImport, ModuleOptions } from '@bunavel/core';
import { isDynamicModule } from '@bunavel/core/internal';

export function isMetadata(value: ModuleImport | ModuleOptions): value is ModuleOptions {
  return typeof value === 'object' && !(value instanceof Promise) && !isDynamicModule(value);
}
