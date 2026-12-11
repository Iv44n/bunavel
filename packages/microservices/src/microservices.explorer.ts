import type { Binding, Class, ModuleRef } from '@bunavel/core/internal';
import { bindEnhancer, handlerMarksWanted, isScoped, markHandler } from '@bunavel/core/internal';
import { type EnhancerDef, getEnhancers, type RouteInfo } from '@bunavel/http';
import { cancelsOnDisconnect } from '@bunavel/http/internal';
import type { RpcContext } from './context/rpc.context';
import { getPatternHandlers } from './decorators/pattern.util';
import type { PatternHandlerDef } from './interfaces/pattern-handler.interface';
import type { PreRequestHookFn } from './interfaces/pre-request-hook.interface';
import { compileHandler } from './pipeline/compile-handler';
import type {
  RpcExceptionFilter,
  RpcGuard,
  RpcInterceptor,
  RpcStep,
} from './pipeline/pipeline.types';
import { HandlerRegistry } from './server/handler-registry';

type Enhancer<T> = Class<T> | T;

/** Global enhancers a server applies to every handler. */
export interface GlobalEnhancers {
  guards: readonly unknown[];
  interceptors: readonly unknown[];
  filters: readonly unknown[];
  /** The default for @CancelOnDisconnect() (the server's `cancelOnDisconnect` option). */
  cancelOnDisconnect?: boolean;
  /** Run before guards on every handler (none: no extra stage). */
  preRequestHooks?: readonly PreRequestHookFn[];
}

const bindGuard = (mod: ModuleRef, item: Enhancer<RpcGuard>): RpcGuard =>
  bindEnhancer<RpcGuard, RpcContext>(mod, item, (get) => ({
    canActivate: (ctx) => get(ctx).canActivate(ctx),
  }));

const bindInterceptor = (mod: ModuleRef, item: Enhancer<RpcInterceptor>): RpcInterceptor =>
  bindEnhancer<RpcInterceptor, RpcContext>(mod, item, (get) => ({
    intercept: (ctx, next) => get(ctx).intercept(ctx, next),
  }));

const bindFilter = (mod: ModuleRef, item: Enhancer<RpcExceptionFilter>): RpcExceptionFilter =>
  bindEnhancer<RpcExceptionFilter, RpcContext>(mod, item, (get, cls) => ({
    catch: (error, ctx) => get(ctx).catch(error, ctx),
    // Filter selection reads @Catch() types from the instance's constructor.
    constructor: cls,
  }));

/**
 * Finds `@MessagePattern` / `@EventPattern` methods on controllers and singleton providers
 * of every module, and compiles each with its guards, interceptors, filters and schema.
 * Request-scoped controllers get a new instance per message.
 */
export class MicroservicesExplorer {
  constructor(
    private readonly root: ModuleRef,
    private readonly onUnhandled: (error: unknown, ctx: RpcContext) => void,
    private readonly warn?: (message: string) => void,
  ) {}

  /** Every handler for a server of `transport`, compiled. */
  explore(transport: string, globals: GlobalEnhancers): HandlerRegistry {
    const registry = new HandlerRegistry();
    const seen = new WeakSet<object>();

    for (const mod of this.root.container.modules) {
      const controllers = new Set<Function>(mod.controllers);

      for (const { cls, reason } of mod.nonSingletons()) {
        const def = getPatternHandlers(cls)[0];

        if (def && !controllers.has(cls))
          throw new Error(
            `@${def.kind === 'event' ? 'EventPattern' : 'MessagePattern'} on ${cls.name}.${String(def.key)}, but ${cls.name} is ${reason}. ` +
              'Message handlers on providers need a singleton: move it to a controller, or drop the request-scoped dependency',
          );
      }

      for (const cls of mod.controllers) {
        if (getPatternHandlers(cls).length === 0) continue;

        const binding = mod.bindingOnce(cls as Class<Record<string | symbol, unknown>>);

        this.compileClass(mod, cls, binding, transport, globals, registry);
      }

      for (const instance of mod.instances()) {
        if (typeof instance !== 'object' || instance === null || seen.has(instance)) continue;

        seen.add(instance);
        const ctor: unknown = instance.constructor;

        if (typeof ctor !== 'function' || controllers.has(ctor)) continue;

        if (getPatternHandlers(ctor).length === 0) continue;

        const binding = {
          scoped: false,
          instance: instance as Record<string | symbol, unknown>,
        } as const;

        this.compileClass(mod, ctor, binding, transport, globals, registry);
      }
    }

    return registry;
  }

  private compileClass(
    mod: ModuleRef,
    cls: Function,
    binding: Binding<Record<string | symbol, unknown>>,
    transport: string,
    globals: GlobalEnhancers,
    registry: HandlerRegistry,
  ): void {
    const enhancers = getEnhancers(cls as Class);
    const pick = (defs: EnhancerDef[], kind: EnhancerDef['kind']) =>
      defs.filter((d) => d.kind === kind).flatMap((d) => d.items);
    const classDefs = enhancers.filter((e) => e.key === undefined);
    const guardsOf = (items: readonly unknown[]) =>
      items.map((e) => bindGuard(mod, e as Enhancer<RpcGuard>));
    const interceptorsOf = (items: readonly unknown[]) =>
      items.map((e) => bindInterceptor(mod, e as Enhancer<RpcInterceptor>));
    const filtersOf = (items: readonly unknown[]) =>
      items.map((e) => bindFilter(mod, e as Enhancer<RpcExceptionFilter>));

    for (const def of getPatternHandlers(cls)) {
      if (def.transport !== undefined && def.transport !== transport) continue;

      const route = def.routeFor ? def.routeFor(cls) : def.route;
      const methodDefs = enhancers.filter((e) => e.key === def.key);
      const guards = [
        ...guardsOf(globals.guards),
        ...guardsOf(pick(classDefs, 'guard')),
        ...guardsOf(pick(methodDefs, 'guard')),
      ];
      const interceptors = [
        ...interceptorsOf(globals.interceptors),
        ...interceptorsOf(pick(classDefs, 'interceptor')),
        ...interceptorsOf(pick(methodDefs, 'interceptor')),
      ];
      const filters = [
        ...filtersOf(pick(methodDefs, 'filter')),
        ...filtersOf(pick(classDefs, 'filter')),
        ...filtersOf(globals.filters),
      ];
      const info: RouteInfo = {
        controller: cls,
        handler: String(def.key),
        method: def.kind === 'event' ? 'EVENT' : 'MESSAGE',
        path: route,
        app: mod.container,
        metadata: new Map([
          ...pick(classDefs, 'metadata'),
          ...pick(methodDefs, 'metadata'),
        ] as Array<[unknown, unknown]>),
      };

      registry.add(
        route,
        compileHandler({
          info,
          kind: def.kind,
          handler: this.handlerStep(cls, binding, def),
          schema: def.schema,
          guards,
          interceptors,
          filters,
          onUnhandled: this.onUnhandled,
          warn: this.warn,
          cancelOnDisconnect: cancelsOnDisconnect(info.metadata, globals.cancelOnDisconnect),
          preRequestHooks: globals.preRequestHooks?.length ? globals.preRequestHooks : undefined,
          scoped:
            binding.scoped ||
            guards.some(isScoped) ||
            interceptors.some(isScoped) ||
            filters.some(isScoped),
        }),
        def.extras,
      );
    }
  }

  /** Calls the method with `(data, transportContext, rpcContext)`. */
  private handlerStep(
    cls: Function,
    binding: Binding<Record<string | symbol, unknown>>,
    def: PatternHandlerDef,
  ): RpcStep {
    const key = def.key;

    if (binding.scoped) {
      if (typeof (cls.prototype as Record<string | symbol, unknown>)[key] !== 'function')
        throw new Error(`${cls.name}.${String(key)} is not a method`);

      // Once a resilient method exists, the handler call is marked (see markHandler).
      if (handlerMarksWanted())
        return (ctx) => {
          const instance = binding.get(ctx._scope!);

          markHandler(ctx, instance, key);

          return (instance[key] as Function).call(instance, ctx.data, ctx.transport, ctx);
        };

      return (ctx) => {
        const instance = binding.get(ctx._scope!);

        return (instance[key] as Function).call(instance, ctx.data, ctx.transport, ctx);
      };
    }

    const instance = binding.instance;
    const method = instance[key];

    if (typeof method !== 'function') throw new Error(`${cls.name}.${String(key)} is not a method`);

    if (handlerMarksWanted())
      return (ctx) => {
        markHandler(ctx, instance, key);

        return method.call(instance, ctx.data, ctx.transport, ctx);
      };

    return (ctx) => method.call(instance, ctx.data, ctx.transport, ctx);
  }
}
