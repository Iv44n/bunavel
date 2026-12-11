import { isDynamicModule } from '@bunavel/core/internal';

export function moduleName(key: unknown): string {
  if (typeof key === 'function') return key.name;

  if (isDynamicModule(key)) return key.module.name;

  return 'a dynamic module promise';
}
