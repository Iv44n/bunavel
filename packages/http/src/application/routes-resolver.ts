import type { Class, ModuleRef } from '@bunavel/core';
import type { Container } from '@bunavel/core/internal';
import type { BunHandler } from '../http/compiler/compiler.types';
import { isMount, type Mountable } from '../http/decorators/mount.decorator';
import type { ErrorMapper } from '../http/error-mapping/error-mapper.interface';
import { ErrorMappers } from '../http/error-mapping/error-mappers';
import { isSqlErrorsMapper, sqlErrors } from '../http/error-mapping/sql-errors';
import type { HttpMethod } from '../http/interfaces/http-method.interface';
import { type Match, Router, type Routes } from '../http/router/router';
import { describeTarget } from '../utils/describe-target';
import { singleton } from '../utils/singleton';
import { getGateway } from '../ws/decorators/web-socket-gateway.decorator';
import { serverWideOptions } from '../ws/gateway/server-wide-options';
import type { ApplicationConfig } from './application-config';
import type { HtmlRoute } from './application.types';
import { FallbackCompiler } from './fallback-compiler';
import { HtmlRoutesCompiler } from './html-routes-compiler';
import { MiddlewareResolver } from './middleware-resolver';
import { NativeStaticRoutes } from './native-static-routes';
import { defaultRequestVersions } from '../http/routing/utils/route-versions';
import { versionExtractor } from '../http/routing/utils/version-extractors';
import { VersionedRoutes } from '../http/routing/utils/versioned-routes';
import { WsServer } from '../ws/server';
import { RoutePaths } from './route-paths';
import { RouteRegistry } from './route-registry';
import { GatewayExplorer } from './gateway-explorer';
import { RouterExplorer } from './router-explorer';
import { StaticAndMountCompiler } from './static-and-mount-compiler';
import { StaticHandlers } from './static-handlers';

/**
 * Builds the route table from every module's controllers, gateways and mounts plus the app's
 * static directories and HTML pages. Compiles once; the result is cached until the app is
 * gone.
 */
export class RoutesResolver {
  readonly registry = new RouteRegistry();
  readonly fallback: FallbackCompiler;
  private readonly middleware: MiddlewareResolver;
  private readonly html: HtmlRoutesCompiler;
  private readonly assets: StaticAndMountCompiler;
  private readonly explorer: RouterExplorer;
  private readonly gatewayExplorer: GatewayExplorer;
  private readonly statics: StaticHandlers;
  private readonly native: NativeStaticRoutes;
  private readonly paths: RoutePaths;
  private readonly versioned = new VersionedRoutes();
  private table: Routes | undefined;
  /** handle()'s router over the compiled table (built on first use). */
  private router: Router | undefined;

  constructor(
    private readonly container: Container,
    private readonly root: ModuleRef,
    private readonly config: ApplicationConfig,
  ) {
    this.middleware = new MiddlewareResolver(container, root, config);
    this.native = new NativeStaticRoutes(config, this.middleware);
    this.statics = new StaticHandlers();
    this.fallback = new FallbackCompiler(root, config, this.middleware, this.statics);
    this.html = new HtmlRoutesCompiler(config, this.registry, this.fallback);
    this.assets = new StaticAndMountCompiler(config, this.registry, this.fallback, this.statics);
    this.paths = new RoutePaths(container, config);
    this.middleware.variants = (t, module) => this.paths.targetVariants(t, module);
    this.explorer = new RouterExplorer(
      config,
      this.registry,
      this.middleware,
      this.fallback,
      this.paths,
      this.versioned,
    );
    this.gatewayExplorer = new GatewayExplorer(config, this.registry, this.paths);
  }

  /**
   * The table listen() hands to Bun.serve. HTML pages go in as { GET: bundle, HEAD: bundle }
   * next to the path's other methods. Bun accepts a bundle per method (probed against
   * Bun.serve in development, runtime bundling and `bun build` output), though its types only
   * list a bundle as a whole route value, which would also answer POST, PUT and DELETE with
   * the page. Static files Bun serves itself go in as { GET: Response, HEAD: Response } (see
   * StaticAssetsOptions.native); app.handle() serves them from JavaScript instead.
   */
  serveRoutes(): Routes {
    return this.withNativeStatic(
      this.withHtml(this.routes(), (p) => p.bundle),
    ) as unknown as Routes;
  }

  /** The route registry, compiling the routes first if needed. */
  compiledRegistry(): RouteRegistry {
    this.routes();

    return this.registry;
  }

  /** What app.handle() runs for `request`: the route Bun.serve would pick, else the 404. */
  matchInProcess(request: Request): Match {
    const url = new URL(request.url);
    const router = (this.router ??= new Router(this.withHtml(this.routes(), (p) => p.inProcess)));

    return (
      router.match(request.method, url.pathname) ?? {
        // The 404, observed (an access line, a span) like the server's.
        handler: this.fallback.observedNotFound,
        params: {},
      }
    );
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

  /** `routes` with the static files Bun serves natively (for listen(); see NativeStaticRoutes). */
  withNativeStatic<T>(
    routes: Record<string, Partial<Record<HttpMethod, BunHandler | T>>>,
  ): Record<string, Partial<Record<HttpMethod, BunHandler | T | Response>>> {
    return this.native.withNative(routes, (def) => this.statics.watcher(def));
  }

  /** Keeps the native static routes in step with the disk, through `reload` (after listen()). */
  attachNativeStatic(reload: (routes: Routes) => void): void {
    this.native.attach(reload);
  }

  /** Stops watching static directories (the app is closing). */
  closeStatic(): void {
    this.native.close();
    this.statics.close();
  }

  /** Custom mappers first, then modules' (ErrorMappers), then the defaults the app hasn't replaced. */
  mappers(): ErrorMapper[] {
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
    this.versioned.clear();
    const routes: Routes = {};

    this.fallback.reset();
    const mappers = this.mappers();

    // Module paths and versions first: middleware patterns expand with them.
    this.paths.prepare();
    this.middleware.collect();
    // Which directories Bun may serve natively (the files are scanned at listen()).
    this.native.compile();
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
          this.gatewayExplorer.compile(mod, record.token as Class, routes, mappers);
        else if (isMount(record.token)) {
          const instance = singleton(mod, record.token as Class<Mountable>, 'Mount');

          if (!instance) throw new Error(`Mount ${record.token.name} could not be resolved`);

          if (instance.path === null) disabledMounts.add(record.token);
          else
            mounts.push({
              path: instance.path,
              fetch: (req, server, ctx) => instance.fetch(req, server, ctx),
              upgrade: instance.upgrade
                ? (req, server) => instance.upgrade!(req, server)
                : undefined,
              owner: record.token.name,
              controller: record.token,
              exact: instance.exact === true,
              observe: instance.observe,
            });
        }
      }
    }

    this.controllersCompiled(routes);
    // Fail at boot (also for init()/handle()), not first at listen(), on conflicting options.
    serverWideOptions(this.registry.gateways);

    for (const m of mounts) this.assets.compileMount(m, routes);

    for (const d of this.config.statics) this.assets.compileStatic(d, routes);

    // The methods each path answers, for 405s: the routes before HTML reservations, which keep
    // the 404, and the pages where Bun routes a GET to them.
    const answered = Object.fromEntries(Object.entries(routes).map(([k, v]) => [k, { ...v }]));

    this.html.compile(routes);
    this.fallback.routesCompiled(answered, this.html.paths);
    // Middleware with per-route settings checks them now, failing the boot rather than requests.
    this.middleware.routesCompiled(this.registry.definitions);

    for (const g of this.middleware.groups) {
      // A written target matches when any of its forms (prefixed, versioned) did.
      const matched = new Set(
        g.include.flatMap((t, i) => (g.hits.has(t) ? [g.includeSource[i]] : [])),
      );

      for (const [k, t] of g.written.entries()) {
        // A config-disabled mount (path null) legitimately has no routes.
        if (!matched.has(k) && !(typeof t === 'function' && disabledMounts.has(t))) {
          console.warn(
            `[bunavel] ${g.module}: middleware forRoutes(${describeTarget(t)}) matches no routes`,
          );
        }
      }
    }

    return routes;
  }

  /**
   * After every controller and gateway: routes under header, media-type or custom
   * versioning go into the table (a dispatcher where a path has versions), and the global
   * prefix joins the controller bases an SPA page keeps for the JSON 404.
   */
  private controllersCompiled(routes: Routes): void {
    const versioning = this.config.versioning;
    const extract = versioning && versionExtractor(versioning);

    if (versioning && extract) {
      // A version nothing answers gets the 404 an unmatched path gets, observed.
      this.versioned.place(routes, extract, defaultRequestVersions(versioning), {
        notFound: this.fallback.observedNotFound,
        failed: this.fallback.observedFailure,
      });
    }

    // WsServer.of() resolves a gateway by its served path or its path as written.
    (this.root.get(WsServer) as WsServer).setGateways(this.registry.gatewayPaths);
    const prefix = this.paths.globalPrefix;

    if (prefix && this.registry.entries.some((e) => e.path.startsWith(`${prefix}/`)))
      this.registry.bases.add(prefix);
  }
}
