import { cancelsOnDisconnect } from '../http/decorators/cancel-on-disconnect.decorator';
import type { Class, ModuleRef } from '@bunavel/core';
import { handlerMarksWanted, markHandler } from '@bunavel/core/internal';
import { compileRoute } from '../http/compiler/compile-route';
import { NO_RESPONSE } from '../http/compiler/response';
import type { Context } from '../http/context';
import type { ErrorMapper } from '../http/error-mapping/error-mapper.interface';
import { getControllerPrefix } from '../http/decorators/controller.decorator';
import { type EnhancerDef, getEnhancers } from '../http/decorators/enhancer.decorator';
import { getRoutes } from '../http/decorators/route.decorators';
import type { CanActivate } from '../http/interfaces/can-activate.interface';
import type { Enhancer } from '../http/interfaces/enhancer.interface';
import type { ExceptionFilter } from '../http/interfaces/exception-filter.interface';
import type { Interceptor } from '../http/interfaces/interceptor.interface';
import type { Routes } from '../http/router/router';
import { bindFilter, bindGuard, bindInterceptor, isScoped, scopeGetter } from '../http/scope';
import { routeBodyLimit } from '../http/upload/body-limit';
import { joinPath } from '../utils/join-path';
import type { SocketData, WsClient } from '../ws/client';
import { getMessages } from '../ws/decorators/subscribe-message.decorator';
import { getGateway } from '../ws/decorators/web-socket-gateway.decorator';
import { compileGateway } from '../ws/gateway/compile-gateway';
import { originPolicy } from '../ws/origin-policy';
import type { ApplicationConfig } from './application-config';
import type { FallbackCompiler } from './fallback-compiler';
import type { MiddlewareResolver } from './middleware-resolver';
import type { RouteRegistry } from './route-registry';

/**
 * Compiles a controller's routes, and a gateway's upgrade route, with their guards,
 * interceptors, filters and middleware.
 */
export class RouterExplorer {
  constructor(
    private readonly config: ApplicationConfig,
    private readonly registry: RouteRegistry,
    private readonly middleware: MiddlewareResolver,
    private readonly fallback: FallbackCompiler,
  ) {}

  compileGateway(
    mod: ModuleRef,
    gatewayClass: Class,
    routes: Routes,
    mappers: ErrorMapper[],
  ): void {
    const def = getGateway(gatewayClass)!;
    // A request-scoped gateway gets one instance per connection, built in the upgrade
    // request's scope (the same instances its guards saw), which lives until the socket closes.
    const binding = mod.binding(gatewayClass as Class<object>);
    const perConnection = binding.scoped;
    const index =
      this.registry.gateways.push(
        compileGateway(
          gatewayClass,
          binding.scoped
            ? (client: WsClient) => binding.get(client.socket.data.scope!)
            : binding.instance,
          getMessages(gatewayClass),
          def.options,
        ),
      ) - 1;

    const path = joinPath(def.path);
    const allowOrigin = originPolicy(def.options.origin, def.path);
    const enhancers = getEnhancers(gatewayClass);
    const methodLevel = enhancers.find((e) => e.key !== undefined && e.kind !== 'metadata');
    if (methodLevel) {
      throw new Error(
        `${gatewayClass.name}.${String(methodLevel.key)}: method-level @Use${methodLevel.kind === 'guard' ? 'Guards' : methodLevel.kind === 'filter' ? 'Filters' : 'Interceptors'}() ` +
          'is not supported on gateway messages yet. Put it on the gateway class (it runs on the upgrade request).',
      );
    }
    const classItems = (kind: EnhancerDef['kind']) =>
      enhancers.filter((e) => e.key === undefined && e.kind === kind).flatMap((e) => e.items);
    // Global guards protect gateways too, so a global auth guard can't be bypassed by connecting over WebSocket.
    const guards = [...this.config.globalGuards, ...classItems('guard')].map((e) =>
      bindGuard(mod, e as Enhancer<CanActivate>),
    );
    const filters = [...classItems('filter'), ...this.config.globalFilters].map((e) =>
      bindFilter(mod, e as Enhancer<ExceptionFilter>),
    );
    const metadata = new Map(classItems('metadata') as Array<[unknown, unknown]>);

    // The upgrade is an ordinary GET route, so guards (auth, rate limits) run on
    // the upgrade request and can reject with a normal HTTP error response.
    const handler = compileRoute({
      info: {
        controller: gatewayClass,
        handler: 'upgrade',
        method: 'GET',
        path,
        metadata,
      },
      handler: (ctx) => {
        // Browsers don't apply the same-origin policy to WebSocket handshakes: check Origin
        // before upgrading so another site can't ride the user's cookies (CSWSH).
        if (allowOrigin && !allowOrigin(ctx.req))
          return new Response('Origin not allowed', { status: 403 });
        const scope = perConnection ? ctx._scope : undefined;
        const data: SocketData = {
          gateway: index,
          client: undefined,
          state: ctx.state,
          url: ctx.req.url,
          scope,
        };
        if (!ctx.server.upgrade(ctx.req, { data }))
          return new Response('Expected a WebSocket upgrade', { status: 426 });
        // The connection owns the scope now; it ends when the socket closes.
        if (scope) scope.detached = true;
        return NO_RESPONSE;
      },
      schemas: undefined,
      guards,
      interceptors: [],
      filters,
      onUnhandled: this.config.onUnhandled,
      held: this.config.held,
      mappers,
      scoped: binding.scoped || guards.some(isScoped) || filters.some(isScoped),
    });
    const slot = (routes[path] ??= {});
    if (slot.GET)
      throw new Error(`Gateway ${gatewayClass.name} conflicts with an existing GET ${path} route`);
    slot.GET = handler;
    this.registry.record(
      { method: 'GET', path, controller: gatewayClass.name, handler: 'websocket' },
      { kind: 'gateway', controller: gatewayClass, guards, metadata },
    );
  }

  compileController(
    mod: ModuleRef,
    controllerClass: Class,
    routes: Routes,
    mappers: ErrorMapper[],
  ): void {
    const prefix = getControllerPrefix(controllerClass);
    if (prefix === undefined)
      throw new Error(`${controllerClass.name} is listed in controllers but has no @Controller()`);

    // A controller that injects anything request-scoped is request-scoped itself: one
    // instance per request, built only on its own routes.
    const binding = mod.bindingOnce(controllerClass as Class<Record<string | symbol, unknown>>);
    const enhancers = getEnhancers(controllerClass);
    const pick = (defs: EnhancerDef[], kind: EnhancerDef['kind']) =>
      defs.filter((d) => d.kind === kind).flatMap((d) => d.items);
    const guardsOf = (items: unknown[]) =>
      items.map((e) => bindGuard(mod, e as Enhancer<CanActivate>));
    const interceptorsOf = (items: unknown[]) =>
      items.map((e) => bindInterceptor(mod, e as Enhancer<Interceptor>));
    const filtersOf = (items: unknown[]) =>
      items.map((e) => bindFilter(mod, e as Enhancer<ExceptionFilter>));

    const classDefs = enhancers.filter((e) => e.key === undefined);
    const globalGuards = guardsOf(this.config.globalGuards);
    const globalInterceptors = interceptorsOf(this.config.globalInterceptors);
    const globalFilters = filtersOf(this.config.globalFilters);

    for (const def of getRoutes(controllerClass)) {
      const method = binding.scoped
        ? (controllerClass.prototype as Record<string | symbol, unknown>)[def.key]
        : binding.instance[def.key];
      if (typeof method !== 'function')
        throw new Error(`${controllerClass.name}.${String(def.key)} is not a method`);
      let handler: (ctx: Context) => unknown;
      // Once a resilient method exists, the handler call is marked (see markHandler).
      const key = def.key;
      if (binding.scoped) {
        const get = scopeGetter(binding);
        handler = handlerMarksWanted()
          ? (ctx) => {
              const instance = get(ctx);
              markHandler(ctx, instance, key);
              return (instance[key] as (ctx: Context) => unknown)(ctx);
            }
          : (ctx) => (get(ctx)[key] as (ctx: Context) => unknown)(ctx);
      } else if (handlerMarksWanted()) {
        const instance = binding.instance;
        handler = (ctx) => {
          markHandler(ctx, instance, key);
          return method.call(instance, ctx);
        };
      } else {
        handler = method.bind(binding.instance) as (ctx: Context) => unknown;
      }

      const methodDefs = enhancers.filter((e) => e.key === def.key);
      const path = joinPath(prefix, def.path);
      const segs = path.split('/');
      const badStar = segs.findIndex(
        (seg, k) => seg.includes('*') && !(k === segs.length - 1 && /^\*\w*$/.test(seg)),
      );
      if (badStar !== -1) {
        throw new Error(
          `${controllerClass.name}.${String(def.key)}: '${path}': a wildcard must be the whole final ` +
            "segment, '*' (or '*name'). Bun would treat '*.png' or '**' as a plain wildcard matching " +
            "every path, and never match a '*' mid-path; filter inside the handler instead",
        );
      }
      const metadata = new Map([
        ...pick(classDefs, 'metadata'),
        ...pick(methodDefs, 'metadata'),
      ] as Array<[unknown, unknown]>);

      const guards = [
        ...globalGuards,
        ...guardsOf(pick(classDefs, 'guard')),
        ...guardsOf(pick(methodDefs, 'guard')),
      ];
      const interceptors = [
        ...globalInterceptors,
        ...interceptorsOf(pick(classDefs, 'interceptor')),
        ...interceptorsOf(pick(methodDefs, 'interceptor')),
      ];
      const filters = [
        ...filtersOf(pick(methodDefs, 'filter')),
        ...filtersOf(pick(classDefs, 'filter')),
        ...globalFilters,
      ];
      // Bun serves HEAD with the GET handler, so a GET route's middleware sees HEAD requests too.
      const middleware = this.middleware.resolve({
        methods: def.method === 'GET' ? ['GET', 'HEAD'] : [def.method],
        template: path,
        controller: controllerClass,
      });

      const compiled = compileRoute({
        info: {
          controller: controllerClass,
          handler: String(def.key),
          method: def.method,
          path,
          metadata,
          maxBodySize: def.schemas ? routeBodyLimit(def.schemas) : undefined,
        },
        handler,
        schemas: def.schemas,
        guards,
        sse: def.sse,
        interceptors,
        filters,
        onUnhandled: this.config.onUnhandled,
        held: this.config.held,
        cancelOnDisconnect: cancelsOnDisconnect(metadata, this.config.cancelOnDisconnect),
        mappers,
        // A request the selector refuses goes through the normal 404 handling.
        onMismatch: (req, server) => this.fallback.notFoundRoute(req, server),
        middleware: middleware.plan,
        scoped:
          binding.scoped ||
          middleware.scoped ||
          guards.some(isScoped) ||
          interceptors.some(isScoped) ||
          filters.some(isScoped),
      });

      const slot = (routes[path] ??= {});
      if (slot[def.method])
        throw new Error(
          `Duplicate route ${def.method} ${path} (in ${controllerClass.name}.${String(def.key)})`,
        );
      slot[def.method] = compiled;
      this.registry.record(
        {
          method: def.method,
          path,
          controller: controllerClass.name,
          handler: String(def.key),
        },
        { kind: 'controller', controller: controllerClass, schemas: def.schemas, guards, metadata },
      );
    }
  }
}
