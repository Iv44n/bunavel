import type { Scope } from '../core.constants';
import type { Provider } from '../interfaces/provider.interface';
import { getInjectableScope } from './get-injectable-scope';

export function declaredScope(p: Provider): Scope | undefined {
  if (typeof p === 'function') return getInjectableScope(p);

  if ('useClass' in p) return p.scope ?? getInjectableScope(p.useClass);

  if ('useFactory' in p) return p.scope;

  return undefined;
}
