import { cancelsOnDisconnect } from '../http/decorators/cancel-on-disconnect.decorator';
import type { Class, ModuleRef } from '@bunavel/core';
import { handlerMarksWanted, markHandler } from '@bunavel/core/internal';
import { compileRoute } from '../http/compiler/compile-route';
import { staticHandler, staticResponse } from '../http/compiler/static-route';
import type { Context } from '../http/context';
import type { ErrorMapper } from '../http/error-mapping/error-mapper.interface';
import { getControllerPrefix } from '../http/decorators/controller.decorator';
import { type EnhancerDef, getEnhancers } from '../http/decorators/enhancer.decorator';
import { getRoutes, type RouteDef } from '../http/decorators/route.decorators';
import { STATIC_ROUTE } from '../http/http.constants';
import type { CanActivate } from '../http/interfaces/can-activate.interface';
import type { Enhancer } from '../http/interfaces/enhancer.interface';
import type { ExceptionFilter } from '../http/interfaces/exception-filter.interface';
import type { Interceptor } from '../http/interfaces/interceptor.interface';
import type { Routes } from '../http/router/router';
import type { VersionedRoutes } from '../http/routing/utils/versioned-routes';
import { bindFilter, bindGuard, bindInterceptor, isScoped, scopeGetter } from '../http/scope';
import { routeBodyLimit } from '../http/upload/body-limit';
import type { ApplicationConfig } from './application-config';
import type { FallbackCompiler } from './fallback-compiler';
import type { MiddlewareResolver } from './middleware-resolver';
import type { RoutePaths } from './route-paths';
import type { RouteRegistry } from './route-registry';

/** Compiles a controller's routes with their guards, interceptors, filters and middleware. */
export class RouterExplorer {
  constructor(
    private readonly config: ApplicationConfig,
    private readonly registry: RouteRegistry,
    private readonly middleware: MiddlewareResolver,
    private readonly fallback: FallbackCompiler,
    private readonly paths: RoutePaths,
    /** Routes under header, media-type or custom versioning, placed once every controller compiled. */
    private readonly versioned: VersionedRoutes,
  ) {}

  compileController(
    mod: ModuleRef,
    controllerClass: Class,
    routes: Routes,
    mappers: ErrorMapper[],
  ): void {
    if (getControllerPrefix(controllerClass) === undefined)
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
    // Read once, outside the loop: a compiled build reads these fields through a lookup.
    const resolver = this.middleware;
    const fallback = this.fallback;
    const onUnhandled = this.config.onUnhandled;
    const held = this.config.held;
    const cancelDefault = this.config.cancelOnDisconnect;
    const byRequest = this.config.versioning !== undefined && this.config.versioning.type !== 'uri';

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
      const where = `${controllerClass.name}.${String(def.key)}`;
      // One path per URI version (else one), resolved now: Bun routes each as a static path.
      const targets = this.paths.controllerRoute(
        mod,
        controllerClass,
        def.key,
        def.method,
        def.path,
      );

      for (const t of targets) checkWildcards(t.path, where);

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
      const enhancersScoped =
        guards.some(isScoped) || interceptors.some(isScoped) || filters.some(isScoped);
      const isStatic = metadata.get(STATIC_ROUTE) === true;

      if (isStatic) for (const t of targets) checkStatic(def, t.path, where);

      for (const { path, base, version, versionBase } of targets) {
        this.registry.bases.add(base);

        // A wildcard page keeps the JSON 404 under every served version, too (`/v1/nothing`).
        if (versionBase) this.registry.bases.add(versionBase);

        // Bun serves HEAD with the GET handler, so a GET route's middleware sees HEAD requests too.
        const middleware = resolver.resolve({
          methods: def.method === 'GET' ? ['GET', 'HEAD'] : [def.method],
          template: path,
          controller: controllerClass,
          version,
        });
        // Nothing else to run: Bun sends the response itself (see @Static()).
        const servesStatic =
          isStatic &&
          Array.isArray(middleware.plan) &&
          middleware.plan.length === 0 &&
          !byRequest &&
          !binding.scoped &&
          guards.length === 0 &&
          interceptors.length === 0 &&
          this.config.instrumentation?.active !== true;

        const info = {
          controller: controllerClass,
          handler: String(def.key),
          method: def.method,
          path,
          version,
          metadata,
          maxBodySize: def.schemas ? routeBodyLimit(def.schemas) : undefined,
          sse: def.sse !== undefined,
          app: mod.container,
        };
        const compiled = servesStatic
          ? staticHandler(staticResponse(handler, info, where))
          : compileRoute({
              info,
              handler,
              schemas: def.schemas,
              guards,
              sse: def.sse,
              interceptors,
              filters,
              onUnhandled,
              instrumentation: this.config.instrumentation,
              held,
              cancelOnDisconnect: cancelsOnDisconnect(metadata, cancelDefault),
              mappers,
              // A request the selector refuses goes through the normal 404 handling, observed.
              onMismatch: fallback.observedNotFound,
              middleware: middleware.plan,
              scoped: binding.scoped || middleware.scoped || enhancersScoped,
            });

        if (byRequest) {
          this.versioned.add(path, def.method, version, compiled, where, metadata);
        } else {
          const slot = (routes[path] ??= {});

          if (slot[def.method])
            throw new Error(
              `Duplicate route ${def.method} ${path}${version === undefined ? '' : ` version '${version}'`} (in ${where})`,
            );

          slot[def.method] = compiled;
        }

        this.registry.record(
          { method: def.method, path, controller: controllerClass.name, handler: String(def.key) },
          {
            kind: 'controller',
            controller: controllerClass,
            schemas: def.schemas,
            guards,
            metadata,
            version,
            sse: def.sse !== undefined,
          },
        );
      }
    }
  }
}

/** A @Static() route answers one GET path, whatever the request: nothing in it may vary. */
function checkStatic(def: RouteDef, path: string, where: string): void {
  const why =
    def.method !== 'GET'
      ? `it's a ${def.method} route; only GET routes can be static`
      : /[:*]/.test(path)
        ? // The full path: a controller or module prefix can hold the parameter.
          `its path '${path}' has a parameter or wildcard`
        : def.sse
          ? "it's an @Sse() route"
          : def.schemas
            ? 'it declares schemas'
            : undefined;

  if (why) throw new Error(`${where}: @Static() doesn't apply: ${why}`);
}

/** A wildcard must be the whole final segment, which is how Bun reads one. */
function checkWildcards(path: string, where: string): void {
  const segs = path.split('/');
  const badStar = segs.findIndex(
    (seg, k) => seg.includes('*') && !(k === segs.length - 1 && /^\*\w*$/.test(seg)),
  );

  if (badStar !== -1) {
    throw new Error(
      `${where}: '${path}': a wildcard must be the whole final segment, '*' (or '*name'). ` +
        "Bun would treat '*.png' or '**' as a plain wildcard matching every path, and never " +
        "match a '*' mid-path; filter inside the handler instead",
    );
  }
}
