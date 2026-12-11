import type { Class } from '../core.types';
import type { ModuleRef } from '../di/module-ref';
import type { RequestScope } from '../di/request-scope';
import type { Binding } from '../interfaces/binding.interface';

/** What a transport's per-message context carries for request-scoped enhancers. */
export interface ScopedContext {
  _scope?: RequestScope | undefined;
}

// Stand-ins for request-scoped enhancers: routes that contain one get a RequestScope.
const scopedStandIns = new WeakSet<object>();

export const isScoped = (item: object): boolean => scopedStandIns.has(item);

/** Mark a stand-in that forwards to a request's instance (see bindEnhancer). */
export const markScoped = (item: object): void => {
  scopedStandIns.add(item);
};

export function scopeOf(ctx: ScopedContext): RequestScope {
  const scope = ctx._scope;

  if (!scope) throw new Error('No request scope on this context');

  return scope;
}

/**
 * The instance to compile into a route, or a stand-in that forwards to the request's
 * instance when the class is request-scoped. `delegate` builds that stand-in.
 */
export function bindEnhancer<T extends object, C extends ScopedContext>(
  mod: ModuleRef,
  item: Class<T> | T,
  delegate: (get: (ctx: C) => T, cls: Class<T>) => T,
): T {
  if (typeof item !== 'function') return item;

  const cls = item as Class<T>;
  const binding: Binding<T> = mod.binding(cls);

  if (!binding.scoped) return binding.instance;

  const standIn = delegate((ctx) => binding.get(scopeOf(ctx)), cls);

  scopedStandIns.add(standIn);

  return standIn;
}
