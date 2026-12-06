import type { DynamicModule } from '../interfaces/module-options.interface';

export function isDynamicModule(value: unknown): value is DynamicModule {
  return typeof value === 'object' && value !== null && 'module' in value;
}
