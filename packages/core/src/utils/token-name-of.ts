import { InjectionToken } from '../di/injection-token';
import { isDynamicModule } from './is-dynamic-module';

export function tokenNameOf(v: unknown): string {
  if (typeof v === 'function') return v.name;

  if (isDynamicModule(v)) return v.module.name;

  if (v instanceof InjectionToken) return v.toString();

  return String(v);
}
