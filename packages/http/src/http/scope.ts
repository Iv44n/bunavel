import { type Binding, REQUEST as CORE_REQUEST, type RequestScope } from '@bunavel/core/internal';
import type { Class, InjectionToken, ModuleRef } from '@bunavel/core';
import type { Context } from './context';
import type { CanActivate } from './interfaces/can-activate.interface';
import type { Enhancer } from './interfaces/enhancer.interface';
import type { ExceptionFilter } from './interfaces/exception-filter.interface';
import type { Interceptor } from './interfaces/interceptor.interface';
import type { MiddlewareFunction } from './middleware/middleware.interface';

/**
 * The current request's `Context`, for request-scoped providers (Nest's `REQUEST`):
 *
 *   @Injectable({ scope: Scope.REQUEST })
 *   class Tenant { readonly id = inject(REQUEST).headers.get('x-tenant'); }
 *
 * Injecting it makes the class request-scoped. In a WebSocket gateway's scope it is the
 * upgrade request.
 */
export const REQUEST = CORE_REQUEST as InjectionToken<Context>;

// Stand-ins for request-scoped enhancers: routes that contain one get a RequestScope.
const scopedStandIns = new WeakSet<object>();

export const isScoped = (item: object): boolean => scopedStandIns.has(item);

function scopeOf(ctx: Context): RequestScope {
  const scope = ctx._scope;
  if (!scope) throw new Error('No request scope on this context');
  return scope;
}

/**
 * The instance to compile into a route, or a stand-in that forwards to the request's
 * instance when the class is request-scoped. `delegate` builds that stand-in.
 */
function bind<T extends object>(
  mod: ModuleRef,
  item: Enhancer<T>,
  delegate: (get: (ctx: Context) => T, cls: Class<T>) => T,
): T {
  if (typeof item !== 'function') return item;
  const cls = item as Class<T>;
  const binding: Binding<T> = mod.binding(cls);
  if (!binding.scoped) return binding.instance;
  const standIn = delegate((ctx) => binding.get(scopeOf(ctx)), cls);
  scopedStandIns.add(standIn);
  return standIn;
}

export const bindGuard = (mod: ModuleRef, item: Enhancer<CanActivate>): CanActivate =>
  bind(mod, item, (get) => ({ canActivate: (ctx) => get(ctx).canActivate(ctx) }));

export const bindInterceptor = (mod: ModuleRef, item: Enhancer<Interceptor>): Interceptor =>
  bind(mod, item, (get) => ({ intercept: (ctx, next) => get(ctx).intercept(ctx, next) }));

export const bindFilter = (mod: ModuleRef, item: Enhancer<ExceptionFilter>): ExceptionFilter =>
  bind(mod, item, (get, cls) => ({
    catch: (error, ctx) => get(ctx).catch(error, ctx),
    // Filter selection reads @Catch() types from the instance's constructor.
    constructor: cls,
  }));

/** A request-scoped middleware class: forwards to the request's instance. */
export function scopedMiddleware(
  get: (ctx: Context) => { use: MiddlewareFunction },
  name: string,
): MiddlewareFunction {
  const fn: MiddlewareFunction = (ctx, next) => {
    const instance = get(ctx);
    if (typeof instance.use !== 'function') {
      throw new Error(`Middleware ${name} needs a use(ctx, next) method`);
    }
    return instance.use(ctx, next);
  };
  scopedStandIns.add(fn);
  return fn;
}

export const scopeGetter =
  <T>(binding: Extract<Binding<T>, { scoped: true }>) =>
  (ctx: Context): T =>
    binding.get(scopeOf(ctx));
