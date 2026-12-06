import type { Class, ModuleRef } from '@bunavel/core';
import type { Container } from '@bunavel/core/internal';
import type { BunHandler } from '../http/compiler/compiler.types';
import { isMount, type Mountable } from '../http/decorators/mount.decorator';
import type { ErrorMapper } from '../http/error-mapping/error-mapper.interface';
import { ErrorMappers } from '../http/error-mapping/error-mappers';
import { isSqlErrorsMapper, sqlErrors } from '../http/error-mapping/sql-errors';
import type { HttpMethod } from '../http/interfaces/http-method.interface';
import type { Routes } from '../http/router/router';
import { describeTarget } from '../utils/describe-target';
import { singleton } from '../utils/singleton';
import { getGateway } from '../ws/decorators/web-socket-gateway.decorator';
import { serverWideOptions } from '../ws/gateway/server-wide-options';
import type { ApplicationConfig } from './application-config';
import type { HtmlRoute } from './application.types';
import { FallbackCompiler } from './fallback-compiler';
import { HtmlRoutesCompiler } from './html-routes-compiler';
import { MiddlewareResolver } from './middleware-resolver';
import { RouteRegistry } from './route-registry';
import { RouterExplorer } from './router-explorer';
import { StaticAndMountCompiler } from './static-and-mount-compiler';

/**
 * Builds the route table from every module's controllers, gateways and mounts plus the
 * app's static directories and HTML pages (Nest's RoutesResolver). Compiles once; the
 * result is cached until the app is gone.
 */
export class RoutesResolver {
  readonly registry = new RouteRegistry();
  readonly fallback: FallbackCompiler;
  private readonly middleware: MiddlewareResolver;
  private readonly html: HtmlRoutesCompiler;
  private readonly assets: StaticAndMountCompiler;
  private readonly explorer: RouterExplorer;
  private table: Routes | undefined;

  constructor(
    private readonly container: Container,
    private readonly root: ModuleRef,
    private readonly config: ApplicationConfig,
  ) {
    this.middleware = new MiddlewareResolver(container, root, config);
    this.fallback = new FallbackCompiler(root, config, this.middleware);
    this.html = new HtmlRoutesCompiler(container, config, this.registry, this.fallback);
    this.assets = new StaticAndMountCompiler(config, this.registry, this.fallback);
    this.explorer = new RouterExplorer(config, this.registry, this.middleware, this.fallback);
  }

  /** Routes have compiled: the configuration can't change anymore. */
  get compiled(): boolean {
    return this.table !== undefined;
  }

  /** The compiled route table, compiling it on first use (a failed compile is retried). */
  routes(): Routes {
    return (this.table ??= this.compile());
  }

  /** `routes` with each HTML page's GET and HEAD set to `pick(page)`. */
  withHtml<T>(
    routes: Routes,
    pick: (page: HtmlRoute) => T,
  ): Record<string, Partial<Record<HttpMethod, BunHandler | T>>> {
    return this.html.withHtml(routes, pick);
  }

  /** Custom mappers first, then modules' (ErrorMappers), then the defaults the app hasn't replaced. */
  private resolvedMappers(): ErrorMapper[] {
    const mappers = [
      ...this.config.errorMappers,
      ...(this.root.get(ErrorMappers) as ErrorMappers).all(),
    ];
    if (this.config.defaultErrorMappings && !mappers.some(isSqlErrorsMapper))
      mappers.push(sqlErrors());
    return mappers;
  }

  private compile(): Routes {
    // Transients built for routes (guards, interceptors) live as long as the app.
    this.container.trackTransients = true;
    try {
      return this.compileRoutes();
    } finally {
      this.container.trackTransients = false;
    }
  }

  private compileRoutes(): Routes {
    this.registry.clear();
    const routes: Routes = {};
    this.fallback.reset();
    const mappers = this.resolvedMappers();
    this.middleware.collect();
    this.fallback.compile(mappers);
    const mounts = [...this.config.mounts];
    const disabledMounts = new Set<Function>();
    for (const mod of this.container.modules) {
      for (const controllerClass of mod.controllers) {
        this.explorer.compileController(mod, controllerClass, routes, mappers);
      }
      for (const record of mod.records.values()) {
        if (typeof record.token !== 'function') continue;
        if (getGateway(record.token))
          this.explorer.compileGateway(mod, record.token as Class, routes, mappers);
        else if (isMount(record.token)) {
          const instance = singleton(mod, record.token as Class<Mountable>, 'Mount');
          if (!instance) throw new Error(`Mount ${record.token.name} could not be resolved`);
          if (instance.path === null) disabledMounts.add(record.token);
          else
            mounts.push({
              path: instance.path,
              fetch: (req, server) => instance.fetch(req, server),
              owner: record.token.name,
              controller: record.token,
              exact: instance.exact === true,
            });
        }
      }
    }
    // Fail at boot (also for init()/handle()), not first at listen(), on conflicting options.
    serverWideOptions(this.registry.gateways);
    for (const m of mounts) this.assets.compileMount(m, routes);
    for (const d of this.config.statics) this.assets.compileStatic(d, routes);
    this.html.compile(routes);
    for (const g of this.middleware.groups) {
      for (const t of g.include) {
        // A config-disabled mount (path null) legitimately has no routes.
        if (!g.hits.has(t) && !(typeof t === 'function' && disabledMounts.has(t))) {
          console.warn(
            `[bunavel] ${g.module}: middleware forRoutes(${describeTarget(t)}) matches no routes`,
          );
        }
      }
    }
    return routes;
  }
}
