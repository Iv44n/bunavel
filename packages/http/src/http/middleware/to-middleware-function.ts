import type { Class, ModuleRef } from '@bunavel/core';
import { isClass } from '../../utils/is-class';
import { scopedMiddleware, scopeGetter } from '../scope';
import type { Middleware, MiddlewareFunction, MiddlewareItem } from './middleware.interface';

/** Class → DI instance's use(); instance → its use(); function → itself. */
export function toMiddlewareFunction(item: MiddlewareItem, mod: ModuleRef): MiddlewareFunction {
  if (typeof item === 'function' && isClass(item)) {
    const binding = mod.binding(item as Class<Middleware>);

    // A request-scoped one is checked on each request's instance (use may be an arrow field).
    if (!binding.scoped && typeof binding.instance.use !== 'function') {
      throw new Error(`Middleware ${item.name} needs a use(ctx, next) method`);
    }

    let fn: MiddlewareFunction;

    if (binding.scoped) fn = scopedMiddleware(scopeGetter(binding), item.name);
    else {
      const instance = binding.instance;

      fn = (ctx, next) => instance.use(ctx, next);
    }

    Object.defineProperty(fn, 'name', { value: item.name });

    return fn;
  }

  if (typeof item === 'function') return item as MiddlewareFunction;

  const fn: MiddlewareFunction = (ctx, next) => item.use(ctx, next);

  Object.defineProperty(fn, 'name', { value: item.constructor?.name ?? 'middleware' });

  return fn;
}
