import type { ModuleRef } from '@bunavel/core';
import type { Container } from '@bunavel/core/internal';
import type { HTMLBundle, Server } from 'bun';
import { ApplicationConfig } from './application/application-config';
import { ApplicationContext } from './application/application-context';
import {
  addHtml,
  checkMappers,
  dispatchInProcess,
  htmlDefsOf,
  logUnhandled,
  newStaticDef,
  stopThenIdle,
  toRequest,
} from './application/application-helpers';
import { GlobalEnhancers } from './application/global-enhancers';
import {
  type ConnectedMicroservice,
  HybridMicroservices,
  type MicroserviceConnectOptions,
} from './application/microservice-host';
import { RoutesResolver } from './application/routes-resolver';
import { observeHandler } from './http/compiler/observe-route';
import { ServerHost } from './application/server-host';
import * as web from './application/web-middleware';
import type { Context } from './http/context';
import type { Mountable } from './http/decorators/mount.decorator';
import type { ErrorMapper } from './http/error-mapping/error-mapper.interface';
import type { HtmlOptions } from './http/html/html.interface';
import type { CanActivate } from './http/interfaces/can-activate.interface';
import type { Enhancer } from './http/interfaces/enhancer.interface';
import type { ExceptionFilter } from './http/interfaces/exception-filter.interface';
import type { Interceptor } from './http/interfaces/interceptor.interface';
import { checkItem } from './http/middleware/middleware-consumer';
import type { MiddlewareItem } from './http/middleware/middleware.interface';
import type { Routes } from './http/router/router';
import type { StaticAssetsOptions } from './http/static/static.interface';
import type { RouteDefinition, RouteEntry } from './interfaces/route-definition.interface';
import { checkTls, type ListenOptions } from './listen';
import type { WsAdapter } from './ws/interfaces/ws-adapter.interface';
import { WsServer } from './ws/server';

/**
 * The HTTP application. Provider lookup, init() and close() come from ApplicationContext;
 * the work is done by collaborators: ApplicationConfig holds what the app was configured
 * with, RoutesResolver compiles it into the route table, ServerHost runs Bun.serve.
 */
export class Application extends ApplicationContext {
  private readonly config: ApplicationConfig;
  private readonly resolver: RoutesResolver;
  private readonly server: ServerHost;
  private readonly hybrid: HybridMicroservices;
  /**
   * Called with errors no filter handled (answered 500). By default logged through the app's
   * LoggerModule when it has one (the line carries the request id), else to the console.
   */
  onUnhandledError: (error: unknown, ctx: Context) => void = (error, ctx) =>
    logUnhandled(this.container.instrumentation, error, ctx);

  constructor(container: Container, root: ModuleRef) {
    // Read through `this` when called, so they see the fields assigned below (and overrides).
    super(container, root, {
      prepare: () => {
        this.routes();
      },
      stop: (timeout) => {
        this.resolver.closeStatic();
        // Then the request scopes work an abort left running holds, within what's left.
        return stopThenIdle(this.server.stop(timeout), this.config.held, timeout);
      },
    });
    this.server = new ServerHost(root);
    this.config = new ApplicationConfig((error, ctx) => this.onUnhandledError(error, ctx));
    this.config.instrumentation = container.instrumentation;
    this.config.held.timeout = () => this.shutdownTimeout;
    this.resolver = new RoutesResolver(container, root, this.config);
    this.hybrid = new HybridMicroservices(container, root, this.config);
    (root.get(GlobalEnhancers) as GlobalEnhancers).attach(this.config, () =>
      this.resolver.mappers(),
    );
  }

  /**
   * Carries WebSocket broadcasts (`WsServer.to(room).emit()`, `client.broadcast()`, namespace
   * emits) to the other instances of the app, e.g. `new RedisWsAdapter(redis)` from
   * `bunavel/redis`. listen() starts it, close() stops it. Call before listen().
   */
  useWebSocketAdapter(adapter: WsAdapter): this {
    (this.root.get(WsServer) as WsServer).useAdapter(adapter);
    return this;
  }

  useGlobalGuards(...guards: Enhancer<CanActivate>[]): this {
    this.config.globalGuards.push(...guards);
    return this;
  }
  useGlobalInterceptors(...interceptors: Enhancer<Interceptor>[]): this {
    this.config.globalInterceptors.push(...interceptors);
    return this;
  }
  useGlobalFilters(...filters: Enhancer<ExceptionFilter>[]): this {
    this.config.globalFilters.push(...filters);
    return this;
  }

  /**
   * App-wide @CancelOnDisconnect(): when the client goes away, the outermost interceptor's
   * next() rejects at once (routes and resolvers; a route's own setting wins). Off by default,
   * which keeps a listener off every request's signal. Call before listen(), init() or handle().
   */
  cancelOnDisconnect(enabled = true): this {
    if (this.resolver.compiled)
      throw new Error('cancelOnDisconnect() must be called before listen(), init() or handle()');
    this.config.cancelOnDisconnect = enabled;
    return this;
  }

  /**
   * Turn known non-HTTP errors into HTTP responses instead of 500s. Each mapper returns an
   * HttpException or undefined; the first hit wins, and exception filters then see the
   * mapped exception (a filter whose @Catch() names the original type still gets the original).
   * Database constraint errors are mapped by default (`sqlErrors()`); passing your own
   * `sqlErrors({...})` replaces that default. Call before listen(), init() or handle().
   *
   *   app.mapErrors(validationErrors(), (e) => e instanceof OutOfStock ? new ConflictException('Out of stock') : undefined);
   */
  mapErrors(...mappers: ErrorMapper[]): this {
    if (this.resolver.compiled)
      throw new Error('mapErrors() must be called before listen(), init() or handle()');
    this.config.errorMappers.push(...checkMappers(mappers));
    return this;
  }

  /** Drop the built-in mappings (`sqlErrors()`), keeping only those passed to mapErrors(). */
  disableDefaultErrorMappings(): this {
    if (this.resolver.compiled)
      throw new Error(
        'disableDefaultErrorMappings() must be called before listen(), init() or handle()',
      );
    this.config.defaultErrorMappings = false;
    return this;
  }

  /**
   * Global middleware: runs first on every request, including mounts and 404s (not
   * WebSocket upgrades). Classes resolve through DI in the root module. Call before
   * listen(), init() or handle(). For per-route middleware, implement
   * `configure(consumer)` on a module.
   */
  use(...middleware: MiddlewareItem[]): this {
    if (this.resolver.compiled)
      throw new Error('use() must be called before listen(), init() or handle()');
    for (const m of middleware) checkItem(m, 'app.use');
    this.config.globalMiddleware.push(...middleware);
    return this;
  }

  /** app.use(compression(options)): zstd, Brotli or gzip, as each client accepts. */
  useCompression(options?: web.CompressionOptions): this {
    return this.use(web.compression(options));
  }

  /** app.use(cors(options)). Call it before auth, which would answer preflights 401. */
  enableCors(options?: web.CorsOptions): this {
    return this.use(web.cors(options));
  }

  /** app.use(securityHeaders(options)): CSP, HSTS and the rest, on static files too. */
  useSecurityHeaders(options?: web.SecurityHeadersOptions): this {
    return this.use(web.securityHeaders(options));
  }

  /** app.use(csrf(options)): unsafe requests must come from the app's origin (and carry a token). */
  useCsrf(options?: web.CsrfOptions): this {
    return this.use(web.csrf(options));
  }

  /** Signed cookies for every request, through signedCookies(ctx). */
  useSignedCookies(options: web.SignedCookiesOptions | web.SignedCookies): this {
    return this.use(web.signedCookiesMiddleware(options));
  }

  /**
   * Serve every method under `path` (and `path/*`) with a fetch-style handler:
   * Better Auth's `auth.handler`, a Hono app's `app.fetch`, etc. Call before
   * listen()/init(). Mounted handlers bypass guards, interceptors and filters.
   * `{ exact: true }` serves only `path` and `path/`, leaving what's under it to the app
   * (other routes, static files, the 404).
   */
  mount(path: string, fetch: Mountable['fetch'], options?: { exact?: boolean }): this {
    if (this.resolver.compiled)
      throw new Error(`mount('${path}') must be called before listen(), init() or handle()`);
    this.config.mounts.push({ path, fetch, owner: 'mount', exact: options?.exact === true });
    return this;
  }

  /**
   * Serve a directory's files under a URL prefix: GET and HEAD, Content-Type from the
   * extension, a weak ETag and Last-Modified with 304s, Range requests, `index.html` for
   * directories. Non-canonical paths ('..', '%2F'), dotfiles and symlinks out of `dir` are
   * refused. Middleware runs as on any route; guards and filters don't. Routes and controllers
   * take precedence; with the default root prefix, files are served for GETs no route claims,
   * before the 404. Where no middleware applies, Bun serves the files itself (see
   * StaticAssetsOptions.native and .middleware).
   *
   *   app.useStaticAssets('./public', { prefix: '/static' });
   */
  useStaticAssets(dir: string, options?: StaticAssetsOptions): this {
    this.config.statics.push(
      newStaticDef(this.resolver.compiled, this.config.statics, dir, options),
    );
    return this;
  }

  /**
   * Serve HTML pages bundled by Bun (`import index from './index.html'`): Bun bundles the
   * page's scripts and stylesheets (TS, TSX, JSX, CSS) and serves them itself, with hot
   * reloading in development (see ListenOptions.development). A path ending in `/*` is a
   * single-page app: it answers GETs no route, mount or static prefix claims, except under
   * `exclude` prefixes (default `['/api']`) and controller prefixes, which keep the JSON 404.
   * Bun serves these pages natively, so middleware, guards and filters don't run on them.
   *
   *   app.useHtml('/', index);
   *   app.useHtml({ '/': home, '/dashboard': dashboard });
   *   app.useHtml('/*', index); // SPA fallback for client-side routes
   */
  useHtml(path: string, page: HTMLBundle, options?: HtmlOptions): this;
  useHtml(pages: Record<string, HTMLBundle>, options?: HtmlOptions): this;
  useHtml(
    pathOrPages: string | Record<string, HTMLBundle>,
    pageOrOptions?: HTMLBundle | HtmlOptions,
    maybeOptions?: HtmlOptions,
  ): this {
    const defs = htmlDefsOf(this.resolver.compiled, pathOrPages, pageOrOptions, maybeOptions);
    addHtml(this.config.htmlPages, defs);
    return this;
  }

  /**
   * Dispatch a request in-process through the exact handlers listen() serves: same routing
   * rules as Bun.serve, guards, pipes, interceptors, filters, 404s. No port is opened, so
   * tests are fast and parallel-safe, with no supertest. WebSocket upgrades answer 426; use
   * listen() for those.
   *
   *   const res = await app.handle('/users/1');
   *   const res = await app.handle('/users', { method: 'POST', body: JSON.stringify(dto), headers: { 'content-type': 'application/json' } });
   */
  async handle(input: Request | string, init?: RequestInit): Promise<Response> {
    await this.init();
    const request = toRequest(input, init);
    return dispatchInProcess(request, this.resolver.matchInProcess(request));
  }

  /**
   * The compiled route table: what gets handed to Bun.serve({ routes }), apart from HTML
   * pages (useHtml()), which listen() adds as Bun's own route values.
   */
  routes(): Routes {
    return this.resolver.routes();
  }

  routeList(): readonly RouteEntry[] {
    return this.resolver.compiledRegistry().entries;
  }

  /** Every compiled route with its schemas, guards and metadata (compiles routes if needed). */
  routeDefinitions(): readonly RouteDefinition[] {
    return this.resolver.compiledRegistry().definitions;
  }

  /** A hybrid app's microservice (needs `bunavel/microservices`): started by startAllMicroservices(). */
  connectMicroservice(options: MicroserviceConnectOptions): ConnectedMicroservice {
    return this.hybrid.connect(options);
  }

  /** Initialize the app, then start every connected microservice. */
  async startAllMicroservices(): Promise<this> {
    await this.init();
    await this.hybrid.startAll();
    return this;
  }

  getMicroservices(): readonly ConnectedMicroservice[] {
    return this.hybrid.all;
  }

  async listen(portOrOptions: number | ListenOptions = {}): Promise<Server<unknown>> {
    const opts = typeof portOrOptions === 'number' ? { port: portOrOptions } : portOrOptions;
    // Before init(), so a bad TLS config fails before any onModuleInit/bootstrap hook runs.
    const tls = checkTls(opts.tls);
    // Fully initialize (routes and gateways compiled, onModuleInit and
    // onApplicationBootstrap done) before accepting a single request.
    await this.init();
    const server = await this.server.listen(opts, {
      tls,
      gateways: this.resolver.registry.gateways,
      held: this.config.held,
      routes: this.resolver.serveRoutes(),
      fetch: observeHandler(
        this.resolver.fallback.notFoundFetch(),
        this.container.instrumentation,
        '*',
      ) as (req: Request, server: Server<unknown>) => Response | Promise<Response>,
    });
    // Changes on disk rebuild the native static routes (a no-op without any).
    this.resolver.attachNativeStatic((routes) => this.server.reload(routes));
    return server;
  }
}
