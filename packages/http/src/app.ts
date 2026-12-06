import type { BunRequest, HTMLBundle, Server, TLSOptions } from 'bun';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  InjectionToken,
  RequestScope,
  RequestScopeRequiredError,
  type ModuleRef,
} from '@bunavel/core';
import { Container } from '@bunavel/core/internal';
import type { ModuleImport } from '@bunavel/core';
import type { Class, Token } from '@bunavel/core';
import {
  compileRoute,
  composeMiddleware,
  createErrorHandler,
  NO_RESPONSE,
  withScope,
  type BunHandler,
  type MiddlewareSelector,
} from './http/compiler';
import {
  checkItem,
  decide,
  fitsTemplate,
  hasAmbiguousSegments,
  isCatchAll,
  isClass,
  pathOf,
  MiddlewareConsumer,
  requestMatches,
  type ConfiguresMiddleware,
  type Middleware,
  type MiddlewareFunction,
  type MiddlewareGroup,
  type MiddlewareItem,
  type RouteShape,
  type RouteTarget,
} from './http/middleware';
import { decodeParam, Router, type Routes } from './http/router';
import { serveStatic, staticDef, type StaticAssetsOptions, type StaticDef } from './http/static';
import { htmlDef, htmlInProcess, type HtmlDef, type HtmlOptions } from './http/html';
import { Context, type RouteInfo } from './http/context';
import { routeBodyLimit } from './http/upload';
import { ErrorMappers, isSqlErrorsMapper, sqlErrors, type ErrorMapper } from './http/errors';
import {
  bindFilter,
  bindGuard,
  bindInterceptor,
  isScoped,
  scopedMiddleware,
  scopeGetter,
} from './http/scope';
import {
  getControllerPrefix,
  getEnhancers,
  getRoutes,
  isMount,
  type EnhancerDef,
  type Mountable,
} from './http/decorators';
import type {
  CanActivate,
  Enhancer,
  ExceptionFilter,
  HttpMethod,
  Interceptor,
  RouteSchemas,
} from './http/types';
import type { SocketData, WsClient } from './ws/client';
import {
  getGateway,
  getMessages,
  normalizeAllowedOrigin,
  type GatewayOptions,
} from './ws/decorators';
import {
  compileGateway,
  createWebSocketHandler,
  serverWideOptions,
  type CompiledGateway,
  type WebSocketRuntime,
} from './ws/gateway';
import { WsServer } from './ws/server';
import { Module } from '@bunavel/core';

export interface OnModuleInit {
  onModuleInit(): unknown;
}
export interface OnApplicationBootstrap {
  onApplicationBootstrap(): unknown;
}
/**
 * Holds shutdown back before the onModuleDestroy phase, while everything is still open and
 * the server still serves (e.g. a pre-stop delay so load balancers drain). Hooks run
 * concurrently, not in construction order, and shutdown awaits them all, so the wait comes
 * before every module's onModuleDestroy whatever the import order. Not in Nest. To react at
 * once instead, listen to `SHUTDOWN_SIGNAL`.
 */
export interface BeforeShutdown {
  beforeShutdown(signal?: string): unknown;
}
export interface OnModuleDestroy {
  onModuleDestroy(): unknown;
}
export interface BeforeApplicationShutdown {
  beforeApplicationShutdown(signal?: string): unknown;
}
export interface OnApplicationShutdown {
  onApplicationShutdown(signal?: string): unknown;
}

export interface ListenOptions {
  /** Default: Bun's own default, $BUN_PORT, then $PORT, then $NODE_PORT, otherwise 3000. */
  port?: number;
  hostname?: string;
  /**
   * Default false. Lets several processes share a port (one per core) on Linux. Off by
   * default: on macOS it lets a second server silently bind a port that's already in use.
   */
  reusePort?: boolean;
  /**
   * Seconds before Bun closes an idle connection, including a request whose handler hasn't
   * written anything yet. Bun's default is 10; max 255; 0 disables. For one long request
   * (SSE, a slow report) call `ctx.server.timeout(ctx.req, 0)` instead.
   */
  idleTimeout?: number;
  /**
   * Bun's development mode, for HTML pages (useHtml()): `true` re-bundles a page on each
   * request with source maps and hot module reloading; `{ hmr: false }` turns HMR off;
   * `{ console: true }` also echoes the browser's console to the terminal. `false` bundles
   * each page once, minified, on its first request. Default: on unless
   * `NODE_ENV=production` (Bun's own default). bunavel's own error responses are the same
   * either way.
   */
  development?: Bun.Serve.Development;
  /**
   * Largest request body Bun accepts on any route, in bytes (Bun's default is 128 MB). Bun
   * answers 413 before a handler runs. Routes can lower it with `maxBodySize`, not raise it.
   */
  maxRequestBodySize?: number;
  /**
   * Serve HTTPS (and wss://) with Bun's built-in TLS. Passed to `Bun.serve({ tls })` as is:
   * `key`/`cert` are the PEM *contents* (string, Buffer, `Bun.file()`, or arrays of those),
   * plus `passphrase`, `ca`, `requestCert` (mTLS), `ciphers`... An array of entries, each
   * with a `serverName`, serves several certificates by SNI. Every entry needs both a key and
   * a cert: Bun would otherwise fall back to plain HTTP without a word.
   */
  tls?: TLSOptions | TLSOptions[] | null | false;
}

export interface RouteEntry {
  method: HttpMethod | '*';
  path: string;
  controller: string;
  handler: string;
}

/**
 * A compiled route with the details tools need, such as OpenAPI generation (see
 * `routeDefinitions()`). `routeList()` is the printable summary of the same routes.
 */
export interface RouteDefinition {
  kind: 'controller' | 'gateway' | 'mount' | 'static';
  method: HttpMethod | '*';
  path: string;
  /** The controller, gateway or @Mount() class; undefined for app.mount() and static files. */
  controller: Function | undefined;
  handler: string;
  /** Validation schemas declared on the route (controllers only). */
  schemas: RouteSchemas | undefined;
  /** Every guard that runs on the route, resolved: global, then class, then method. */
  guards: readonly CanActivate[];
  /** SetMetadata() values, class then method (what guards read from ctx.route.metadata). */
  metadata: ReadonlyMap<unknown, unknown>;
}

const NO_GUARDS: readonly CanActivate[] = [];
const NO_METADATA: ReadonlyMap<unknown, unknown> = new Map();

function joinPath(...parts: string[]): string {
  const joined = parts
    .flatMap((p) => p.split('/'))
    .filter(Boolean)
    .join('/');
  return `/${joined}`;
}

export class Application {
  private readonly globalGuards: Enhancer<CanActivate>[] = [];
  private readonly globalInterceptors: Enhancer<Interceptor>[] = [];
  private readonly globalFilters: Enhancer<ExceptionFilter>[] = [];
  private readonly globalMiddleware: MiddlewareItem[] = [];
  private readonly errorMappers: ErrorMapper[] = [];
  private defaultErrorMappings = true;
  /** Resolved at compile time: app.use() middleware, then every module's configure() groups. */
  private middleware: MiddlewarePlan = { global: [], groups: [], pathTargeted: false };
  /** Serves unmatched requests; wraps app.use() and catch-all module middleware when there is any. */
  private notFoundRoute: BunHandler = notFound;
  private fallbackErrors: ReturnType<typeof createErrorHandler> | undefined;
  /** Resolved at compile time from mapErrors() and the defaults. */
  private mappers: ErrorMapper[] = [];
  /** Some global filter is request-scoped, so 404/mount middleware chains need a scope. */
  private fallbackScoped = false;
  private server: Server<unknown> | undefined;
  private routeTable: Routes | undefined;
  private router: Router | undefined;
  private readonly entries: RouteEntry[] = [];
  private readonly definitions: RouteDefinition[] = [];
  private readonly mounts: MountDef[] = [];
  private readonly statics: StaticDef[] = [];
  private readonly htmlPages: HtmlDef[] = [];
  /** Route keys served by an HTML page: its bundle (for listen()) and an in-process handler (for handle()). */
  private htmlRoutes = new Map<string, HtmlRoute>();
  /** The 404 handler's last step: root-prefix static files, then the JSON 404. */
  private notFoundLast: (ctx: Context) => Response | Promise<Response> = notFound;
  private readonly gateways: CompiledGateway[] = [];
  private ws: WebSocketRuntime | undefined;
  private initializing: Promise<void> | undefined;
  private closing: Promise<void> | undefined;
  /** How long close() waits for in-flight requests before forcing connections shut. */
  shutdownTimeout = 10_000;
  /**
   * How long close() waits for `beforeShutdown` hooks before going on with shutdown anyway
   * (logged). Default 30_000; Infinity waits forever. Keep pre-stop delays below it.
   */
  beforeShutdownTimeout = 30_000;
  onUnhandledError: (error: unknown, ctx: Context) => void = (error, ctx) => {
    const id = ctx.requestId === undefined ? '' : ` [${ctx.requestId}]`;
    console.error(
      `[bunavel] Unhandled error in ${ctx.route.method} ${ctx.route.path}${id}:`,
      error,
    );
  };

  constructor(
    protected readonly container: Container,
    protected readonly root: ModuleRef,
  ) {
    // Registered by bootstrap(): every entry point (Bunavel.create, the testing module) shares
    // it, and an app built without it fails here rather than never aborting SHUTDOWN_SIGNAL.
    this.shutdownController = root.get(SHUTDOWN_CONTROLLER) as AbortController;
  }
  private readonly shutdownController: AbortController;

  /** Resolve a provider from the root module (or anywhere it can see). */
  get<T>(token: Token<T>): T {
    return this.root.get(token) as T;
  }

  /**
   * Resolve a provider inside a request scope (Nest's `moduleRef.resolve()`), e.g. a
   * request-scoped service in a test: `app.resolve(Svc, new RequestScope(fakeRequest))`.
   * Pass the same scope to share instances; end it with `scope.end()` to run
   * onRequestDestroy hooks (an ended scope can't resolve anything more).
   */
  resolve<T>(token: Token<T>, scope: RequestScope): T {
    return this.root.resolve(token, scope);
  }

  useGlobalGuards(...guards: Enhancer<CanActivate>[]): this {
    this.globalGuards.push(...guards);
    return this;
  }
  useGlobalInterceptors(...interceptors: Enhancer<Interceptor>[]): this {
    this.globalInterceptors.push(...interceptors);
    return this;
  }
  useGlobalFilters(...filters: Enhancer<ExceptionFilter>[]): this {
    this.globalFilters.push(...filters);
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
    if (this.routeTable)
      throw new Error('mapErrors() must be called before listen(), init() or handle()');
    for (const m of mappers) {
      if (typeof m !== 'function') throw new Error('app.mapErrors(): expected mapper functions');
    }
    this.errorMappers.push(...mappers);
    return this;
  }

  /** Drop the built-in mappings (`sqlErrors()`), keeping only those passed to mapErrors(). */
  disableDefaultErrorMappings(): this {
    if (this.routeTable)
      throw new Error(
        'disableDefaultErrorMappings() must be called before listen(), init() or handle()',
      );
    this.defaultErrorMappings = false;
    return this;
  }

  /** Custom mappers first, then modules' (ErrorMappers), then the defaults the app hasn't replaced. */
  private resolvedMappers(): ErrorMapper[] {
    const mappers = [...this.errorMappers, ...(this.root.get(ErrorMappers) as ErrorMappers).all()];
    if (this.defaultErrorMappings && !mappers.some(isSqlErrorsMapper)) mappers.push(sqlErrors());
    return mappers;
  }

  /**
   * Global middleware: runs first on every request, including mounts and 404s (not
   * WebSocket upgrades). Classes resolve through DI in the root module. Call before
   * listen(), init() or handle(). For per-route middleware, implement
   * `configure(consumer)` on a module.
   */
  use(...middleware: MiddlewareItem[]): this {
    if (this.routeTable)
      throw new Error('use() must be called before listen(), init() or handle()');
    for (const m of middleware) checkItem(m, 'app.use');
    this.globalMiddleware.push(...middleware);
    return this;
  }

  /**
   * Serve every method under `path` (and `path/*`) with a fetch-style handler:
   * Better Auth's `auth.handler`, a Hono app's `app.fetch`, etc. Call before
   * listen()/init(). Mounted handlers bypass guards, interceptors and filters.
   * `{ exact: true }` serves only `path` and `path/`, leaving what's under it to the app
   * (other routes, static files, the 404).
   */
  mount(path: string, fetch: Mountable['fetch'], options?: { exact?: boolean }): this {
    if (this.routeTable)
      throw new Error(`mount('${path}') must be called before listen(), init() or handle()`);
    this.mounts.push({ path, fetch, owner: 'mount', exact: options?.exact === true });
    return this;
  }

  /**
   * Serve a directory's files under a URL prefix (Nest's `app.useStaticAssets()`): GET and
   * HEAD, Content-Type from the extension, Last-Modified and ETag with 304s, Range requests,
   * `index.html` for directories. Non-canonical paths ('..', '%2F'), dotfiles and symlinks
   * out of `dir` are refused. Middleware runs as on any route; guards and filters don't.
   * Routes and controllers take precedence; with the default root prefix, files are served
   * for GETs no route claims, before the 404.
   *
   *   app.useStaticAssets('./public', { prefix: '/static' });
   */
  useStaticAssets(dir: string, options?: StaticAssetsOptions): this {
    if (this.routeTable)
      throw new Error(
        `useStaticAssets('${dir}') must be called before listen(), init() or handle()`,
      );
    const def = staticDef(dir, options);
    if (
      this.statics.some((d) => d.key === def.key && (def.key !== undefined || d.dir === def.dir))
    ) {
      throw new Error(`useStaticAssets('${dir}'): '${def.prefix || '/'}' is already served`);
    }
    this.statics.push(def);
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
    const single = typeof pathOrPages === 'string';
    const pages: Array<[string, unknown]> = single
      ? [[pathOrPages, pageOrOptions]]
      : Object.entries(pathOrPages);
    const options: HtmlOptions | undefined = single ? maybeOptions : (pageOrOptions as HtmlOptions);
    if (this.routeTable) {
      throw new Error(
        `useHtml('${pages[0]?.[0]}') must be called before listen(), init() or handle()`,
      );
    }
    // With a map, the options belong to its wildcard pages: there must be one.
    if (!single && options?.exclude !== undefined && !pages.some(([p]) => p.endsWith('/*'))) {
      throw new Error(
        `useHtml({ ${pages.map(([p]) => `'${p}'`).join(', ')} }): 'exclude' only applies to a wildcard page like '/*'`,
      );
    }
    const defs = pages.map(([path, page]) =>
      htmlDef(path, page, single || path.endsWith('/*') ? options : undefined),
    );
    for (const def of defs) {
      if (this.htmlPages.some((d) => d.path === def.path)) {
        throw new Error(`useHtml('${def.path}'): '${def.path}' already serves an HTML page`);
      }
      this.htmlPages.push(def);
    }
    return this;
  }

  /**
   * Dispatch a request in-process through the exact handlers listen() serves:
   * same routing rules as Bun.serve, guards, pipes, interceptors, filters, 404s.
   * No port is opened, so tests are fast and parallel-safe (Nest users: this
   * replaces supertest). WebSocket upgrades answer 426; use listen() for those.
   *
   *   const res = await app.handle('/users/1');
   *   const res = await app.handle('/users', { method: 'POST', body: JSON.stringify(dto), headers: { 'content-type': 'application/json' } });
   */
  async handle(input: Request | string, init?: RequestInit): Promise<Response> {
    await this.init();
    const request =
      typeof input === 'string'
        ? new Request(input.startsWith('/') ? `http://localhost${input}` : input, init)
        : init
          ? new Request(input, init)
          : input;
    const url = new URL(request.url);
    const match = (this.router ??= new Router(this.withHtml((p) => p.inProcess))).match(
      request.method,
      url.pathname,
    ) ?? { handler: this.notFoundRoute, params: {} };
    const cookies = withRouteFields(request, match.params);
    let response: Response | undefined;
    try {
      response = await match.handler(request as BunRequest, inProcessServer);
    } catch (error) {
      // Bun still applies cookie changes to its error response; so do we.
      response = uncaught(error);
    }
    if (!response) return new Response('Expected a WebSocket upgrade', { status: 426 });
    response = withCookies(response, cookies);
    if (request.method === 'HEAD') {
      response = new Response(null, {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      });
    }
    return response;
  }

  /**
   * The compiled route table: what gets handed to Bun.serve({ routes }), apart from HTML
   * pages (useHtml()), which listen() adds as Bun's own route values.
   */
  routes(): Routes {
    return (this.routeTable ??= this.compile());
  }

  routeList(): readonly RouteEntry[] {
    this.routes();
    return this.entries;
  }

  /** Every compiled route with its schemas, guards and metadata (compiles routes if needed). */
  routeDefinitions(): readonly RouteDefinition[] {
    this.routes();
    return this.definitions;
  }

  /** Records a compiled route in routeList() and routeDefinitions(). */
  private record(
    entry: RouteEntry,
    detail: Pick<RouteDefinition, 'kind'> & Partial<RouteDefinition>,
  ): void {
    this.entries.push(entry);
    this.definitions.push({
      method: entry.method,
      path: entry.path,
      handler: entry.handler,
      controller: undefined,
      schemas: undefined,
      guards: NO_GUARDS,
      metadata: NO_METADATA,
      ...detail,
    });
  }

  /**
   * Compile routes, run onModuleInit for enhancers created during compilation,
   * then onApplicationBootstrap. Idempotent. listen() calls it; call it directly
   * for apps without HTTP (queue workers, cron-only processes).
   */
  init(): Promise<void> {
    if (this.closing) return Promise.reject(new Error('Application is closing'));
    // A failed init is not cached, so it can be retried (hooks that already succeeded don't run again).
    return (this.initializing ??= this.runInit().catch((error: unknown) => {
      this.initializing = undefined;
      throw error;
    }));
  }

  private async runInit(): Promise<void> {
    this.routes();
    await this.container.runHook('onModuleInit');
    await this.container.runHook('onApplicationBootstrap');
  }

  async listen(portOrOptions: number | ListenOptions = {}): Promise<Server<unknown>> {
    const opts = typeof portOrOptions === 'number' ? { port: portOrOptions } : portOrOptions;
    // Before init(), so a bad TLS config fails before any onModuleInit/bootstrap hook runs.
    const tls = checkTls(opts.tls);
    // Fully initialize (routes and gateways compiled, onModuleInit and
    // onApplicationBootstrap done) before accepting a single request.
    await this.init();
    // close() may have been called while init() was running.
    if (this.closing) throw new Error('Application was closed before it started listening');
    const wsServer = this.root.get(WsServer) as WsServer;
    const ws = (this.ws = createWebSocketHandler(this.gateways, wsServer, (e, where) =>
      console.error(`[bunavel] Unhandled error in ${where}:`, e),
    ));
    // Always configured: an idle websocket handler costs nothing until a gateway upgrades.
    this.server = Bun.serve({
      // Leaving port unset lets Bun read $BUN_PORT / $PORT / $NODE_PORT (Cloud Run, Render, Fly...).
      port: opts.port,
      hostname: opts.hostname,
      reusePort: opts.reusePort ?? false,
      idleTimeout: opts.idleTimeout,
      development: opts.development ?? process.env.NODE_ENV !== 'production',
      maxRequestBodySize: opts.maxRequestBodySize,
      // HTML pages go in as { GET: bundle, HEAD: bundle } next to the path's other methods.
      // Bun accepts a bundle per method (probed against Bun.serve in development, runtime
      // bundling and `bun build` output), though its types only list a bundle as a whole
      // route value, which would also answer POST, PUT and DELETE with the page.
      tls,
      routes: this.withHtml((p) => p.bundle) as unknown as Routes,
      fetch: this.notFoundFetch(),
      error: uncaught,
      websocket: ws.handler,
    }) as Server<unknown>;
    wsServer.attach(this.server);
    return this.server;
  }

  enableShutdownHooks(signals: NodeJS.Signals[] = ['SIGTERM', 'SIGINT']): this {
    for (const s of signals) {
      process.once(s, () => {
        // close() is idempotent: a second signal waits for the same shutdown.
        this.close(s)
          .catch((error: unknown) => console.error('[bunavel] Error during shutdown:', error))
          .finally(() => process.exit(0));
      });
    }
    return this;
  }

  /** Graceful shutdown. Safe to call more than once; every caller awaits the same run. */
  close(signal?: string): Promise<void> {
    return (this.closing ??= this.shutdown(signal));
  }

  /**
   * SHUTDOWN_SIGNAL aborts, beforeShutdown (all at once), then Nest's order: onModuleDestroy →
   * beforeApplicationShutdown → stop the server → onApplicationShutdown. Those phases run
   * in reverse construction order (dependents before dependencies), and a throwing hook
   * never skips the rest.
   * Work that needs open connections (draining jobs) belongs in
   * beforeApplicationShutdown; closing connections belongs in onApplicationShutdown.
   */
  /** The beforeShutdown phase, bounded by beforeShutdownTimeout so a hung hook can't stall close(). */
  private async runBeforeShutdown(signal: string | undefined): Promise<void> {
    const hooks = this.container.runHook('beforeShutdown', signal, {
      isolate: true,
      concurrent: true,
    });
    const ms = this.beforeShutdownTimeout;
    // setTimeout clamps delays above 2^31-1 ms (and Infinity) to ~1 ms: those mean no limit.
    if (!(Number.isFinite(ms) && ms >= 0 && ms <= 2 ** 31 - 1)) return hooks;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(true), ms);
    });
    try {
      if (await Promise.race([hooks.then(() => false), timedOut]))
        console.error(
          `[bunavel] beforeShutdown hooks still running after ${ms}ms (beforeShutdownTimeout); continuing shutdown`,
        );
    } finally {
      clearTimeout(timer);
    }
  }

  private async shutdown(signal?: string): Promise<void> {
    // Tell bootstrap hooks still waiting on something outside the app to stop waiting.
    this.shutdownController.abort(signal ?? 'close');
    // Let an in-flight init()/listen() settle first, so it can't bind a port after we stop.
    await this.initializing?.catch(() => {});
    await this.runBeforeShutdown(signal);
    await this.container.runHook('onModuleDestroy', undefined, { reverse: true, isolate: true });
    await this.container.runHook('beforeApplicationShutdown', signal, {
      reverse: true,
      isolate: true,
    });
    const server = this.server;
    if (server) {
      // Open websockets would keep stop() pending forever.
      this.ws?.closeAll(1001, 'Server shutting down');
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        // setTimeout clamps delays above 2^31-1 ms (and Infinity) to ~1 ms, so those mean "no timeout".
        const bounded =
          Number.isFinite(this.shutdownTimeout) && this.shutdownTimeout <= 2 ** 31 - 1;
        const timedOut = new Promise<true>((resolve) => {
          if (bounded) timer = setTimeout(() => resolve(true), this.shutdownTimeout);
        });
        const forced = await Promise.race([server.stop().then(() => false), timedOut]);
        if (forced) await server.stop(true);
      } catch (error) {
        console.error('[bunavel] Error stopping the server:', error);
      } finally {
        // Cleared as soon as the stop settles, so it can't keep the process alive.
        clearTimeout(timer);
        (this.root.get(WsServer) as WsServer).attach(undefined);
      }
    }
    await this.container.runHook('onApplicationShutdown', signal, { reverse: true, isolate: true });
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
    // Start clean so a retry after a failed compile can't duplicate entries.
    this.entries.length = 0;
    this.definitions.length = 0;
    this.gateways.length = 0;
    const routes: Routes = {};
    this.fallbackErrors = undefined;
    this.mappers = this.resolvedMappers();
    this.middleware = this.collectMiddleware();
    this.notFoundRoute = this.compileNotFound();
    const mounts = [...this.mounts];
    const disabledMounts = new Set<Function>();
    for (const mod of this.container.modules) {
      for (const controllerClass of mod.controllers) {
        this.compileController(mod, controllerClass, routes);
      }
      for (const record of mod.records.values()) {
        if (typeof record.token !== 'function') continue;
        if (getGateway(record.token)) this.compileGatewayRoute(mod, record.token as Class, routes);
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
    serverWideOptions(this.gateways);
    for (const m of mounts) this.compileMount(m, routes);
    for (const d of this.statics) this.compileStatic(d, routes);
    this.compileHtml(routes);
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

  /**
   * Resolve app.use() middleware and call each module's configure(consumer). Module order:
   * global modules, then by import depth from the root (root first), so app-level
   * middleware (auth, request context) runs before feature modules' middleware.
   */
  private collectMiddleware(): MiddlewarePlan {
    const global = this.globalMiddleware.map((m) => toMiddlewareFunction(m, this.root));
    const groups: ResolvedGroup[] = [];
    // Module classes were constructed in boot() (dependency order); configure root-first.
    for (const mod of this.modulesRootFirst()) {
      const instance = mod.instantiate(mod.type) as Partial<ConfiguresMiddleware>;
      if (typeof instance.configure !== 'function') continue;
      const consumer = new MiddlewareConsumer();
      const result: unknown = instance.configure(consumer);
      if (result instanceof Promise) {
        throw new Error(
          `${mod.name}.configure() must be synchronous (it runs while routes compile)`,
        );
      }
      for (const g of consumer.groups) {
        for (const t of g.include) {
          if (
            typeof t === 'function' &&
            getControllerPrefix(t as Class) === undefined &&
            !isMount(t)
          ) {
            throw new Error(
              `${mod.name}.configure(): forRoutes(${t.name}) is not a @Controller() or @Mount() class`,
            );
          }
        }
        groups.push({
          ...g,
          fns: g.items.map((m) => toMiddlewareFunction(m, mod)),
          module: mod.name,
          hits: new Set(),
        });
      }
    }
    const pathTargeted = groups.some((g) =>
      [...g.include, ...g.exclude].some((t) => typeof t !== 'function' && !isCatchAll(pathOf(t))),
    );
    return { global, groups, pathTargeted };
  }

  private modulesRootFirst(): ModuleRef[] {
    const depth = new Map<ModuleRef, number>([[this.root, 0]]);
    const queue = [this.root];
    for (let i = 0; i < queue.length; i++) {
      const mod = queue[i]!;
      for (const imported of mod.imports) {
        if (depth.has(imported)) continue;
        depth.set(imported, depth.get(mod)! + 1);
        queue.push(imported);
      }
    }
    const rank = (m: ModuleRef) => (m.global ? -1 : (depth.get(m) ?? Number.MAX_SAFE_INTEGER));
    // Array.prototype.sort is stable: ties keep container (dependency) order.
    return [...this.container.modules].sort((a, b) => rank(a) - rank(b));
  }

  /**
   * The middleware for one route: app.use() first, then each module group that applies, in
   * module order. Decided at boot when every target is (see decide()); otherwise a selector
   * that checks the path-dependent targets per request, caching one array per selection.
   */
  private planMiddleware(shape: RouteShape): {
    plan: MiddlewareFunction[] | MiddlewareSelector;
    /** Some middleware that may run here is request-scoped. */
    scoped: boolean;
  } {
    type Entry = {
      fns: MiddlewareFunction[];
      include: RouteTarget[] | null;
      exclude: RouteTarget[];
    };
    const entries: Entry[] = [];
    if (this.middleware.global.length > 0) {
      entries.push({ fns: this.middleware.global, include: null, exclude: [] });
    }
    for (const g of this.middleware.groups) {
      const include = g.include.map((t) => [t, decide(t, shape)] as const);
      // Hits: real route definitions, plus targets that always apply to 404s (CORS on '*').
      // (A root-prefix static directory may serve any path, so 'maybe' counts there too.)
      const anyPath = shape.template !== undefined || this.statics.some((s) => s.key === undefined);
      for (const [t, d] of include) {
        if (anyPath ? d !== 'never' : d === 'always') g.hits.add(t);
      }
      if (include.every(([, d]) => d === 'never')) continue;
      const exclude = g.exclude.map((t) => [t, decide(t, shape)] as const);
      if (exclude.some(([, d]) => d === 'always')) continue;
      entries.push({
        fns: g.fns,
        include: include.some(([, d]) => d === 'always')
          ? null
          : include.filter(([, d]) => d === 'maybe').map(([t]) => t),
        exclude: exclude.filter(([, d]) => d === 'maybe').map(([t]) => t),
      });
    }
    const scoped = entries.some((e) => e.fns.some(isScoped));
    const fixed = entries.every((e) => e.include === null && e.exclude.length === 0)
      ? entries.flatMap((e) => e.fns)
      : undefined;
    const template = shape.template;
    // Once any middleware is path-targeted, every param/wildcard route checks that the request
    // path is unambiguous, however its own middleware was decided: Bun routes on the raw path
    // ('/public/../admin/x' → '/public/*') but hands over a normalized req.url.
    const strict = template !== undefined && /[:*]/.test(template) && this.middleware.pathTargeted;
    if (fixed && !strict) return { plan: fixed, scoped };
    const byMask = new Map<string, MiddlewareFunction[]>();
    const plan: MiddlewareSelector = (req) => {
      if (template !== undefined) {
        const path = pathnameOf(req.url);
        // With a missing or unparseable Host, Bun leaves '..' unresolved in req.url: refuse.
        if (hasAmbiguousSegments(path)) return null;
        if (!fitsTemplate(template, path, req.params, decodeParam)) return null;
      }
      if (fixed) return fixed;
      const path = pathnameOf(req.url);
      let mask = '';
      for (const e of entries) {
        const on =
          (e.include === null ||
            e.include.some((t) => requestMatches(t, req.method, path, 'include'))) &&
          !e.exclude.some((t) => requestMatches(t, req.method, path, 'exclude'));
        mask += on ? '1' : '0';
      }
      let fns = byMask.get(mask);
      if (!fns)
        byMask.set(mask, (fns = entries.filter((_, k) => mask[k] === '1').flatMap((e) => e.fns)));
      return fns;
    };
    return { plan, scoped };
  }

  /** A handler for mounts and 404s (no compiled route): last, wrapped in the planned middleware. */
  private withMiddleware(
    shape: RouteShape,
    info: RouteInfo,
    last: (ctx: Context) => Response | Promise<Response>,
    cloneBody: boolean,
  ): BunHandler | undefined {
    const { plan, scoped: middlewareScoped } = this.planMiddleware(shape);
    if (Array.isArray(plan) && plan.length === 0) return undefined;
    const handleError = this.fallbackErrorHandler();
    const scoped = middlewareScoped || this.fallbackScoped;
    const context = (req: BunRequest, server: Server<unknown>) => {
      const ctx = new Context(req, server, info);
      ctx._cloneBody = cloneBody;
      return ctx;
    };
    type Responder = (ctx: Context) => Response | Promise<Response>;
    // Chains that may reach request-scoped middleware or filters run inside a scope.
    const compose = (fns: MiddlewareFunction[]): Responder => {
      const chain = composeMiddleware(fns, last, handleError);
      return scoped ? (ctx) => withScope(ctx, chain) : chain;
    };
    if (Array.isArray(plan)) {
      const chain = compose(plan);
      return (req, server) => chain(context(req, server));
    }
    const chains = new WeakMap<
      MiddlewareFunction[],
      (ctx: Context) => Response | Promise<Response>
    >();
    return (req, server) => {
      const fns = plan(req);
      if (fns === null) return this.notFoundRoute(req, server) as Response | Promise<Response>;
      const ctx = context(req, server);
      if (fns.length === 0) return last(ctx);
      let chain = chains.get(fns);
      if (!chain) chains.set(fns, (chain = compose(fns)));
      return chain(ctx);
    };
  }

  /**
   * A useStaticAssets() prefix: GET and HEAD under it, wrapped in the planned middleware
   * like any route (other methods and missing files get the normal 404 handling).
   */
  private compileStatic(d: StaticDef, routes: Routes): void {
    if (d.key === undefined) {
      // Root files are served by the 404 handler, which a GET '/*' route or root mount
      // would never reach.
      const shadows = Object.entries(routes).filter(
        ([key, slot]) => /^\/\*\w*$/.test(key) && (slot.GET || slot.HEAD),
      );
      for (const [key, slot] of Object.entries(routes)) {
        if (/^\/:\w+$/.test(key) && (slot.GET || slot.HEAD)) {
          console.warn(
            `[bunavel] useStaticAssets('${d.dir}'): GET '${key}' answers every top-level path, so top-level files are never served`,
          );
        }
      }
      if (shadows.length > 0) {
        throw new Error(
          `useStaticAssets('${d.dir}'): a GET '/*' route (or a root mount) would shadow every file. ` +
            "Give the static files a prefix, e.g. { prefix: '/assets' }",
        );
      }
      this.record(
        { method: 'GET', path: '/*', controller: 'static', handler: d.dir },
        { kind: 'static' },
      );
      return;
    }
    // A broader GET wildcard ('/api/*' over '/api/files') would never see misses under the
    // prefix: Bun prefers the longer static route.
    for (const [key, s] of Object.entries(routes)) {
      const base = key.replace(/\/\*\w*$/, '');
      // '/*' itself is fine (Bun prefers the longer '/assets/*'), as are other static dirs.
      const own = this.statics.some((o) => o.key === key);
      if (
        base !== key &&
        base !== '' &&
        !own &&
        (s.GET || s.HEAD) &&
        d.prefix.startsWith(`${base}/`)
      ) {
        throw new Error(
          `useStaticAssets('${d.dir}', { prefix: '${d.prefix}' }) sits under GET '${key}', which ` +
            'would stop receiving requests there; use a prefix outside it',
        );
      }
    }
    const slot = (routes[d.key] ??= {});
    // Only GET and HEAD are claimed: a POST route under the same prefix can coexist.
    if (slot.GET || slot.HEAD) {
      throw new Error(`useStaticAssets('${d.dir}'): GET '${d.key}' is already a route`);
    }
    const serve = serveStatic(d);
    const info: RouteInfo = {
      controller: serveStatic,
      handler: 'static',
      method: 'GET',
      path: d.key,
      metadata: new Map(),
    };
    // A miss falls back like any unmatched GET (root-prefix files, then the 404), with or
    // without middleware.
    // Read at request time, so compile order doesn't matter.
    const last = async (ctx: Context): Promise<Response> =>
      (await serve(ctx.req)) ?? this.notFoundLast(ctx);
    const handler: BunHandler =
      this.withMiddleware(
        { methods: ['GET', 'HEAD'], template: d.key, controller: undefined },
        info,
        last,
        false,
      ) ?? ((req, server) => serve(req).then((res) => res ?? this.notFoundRoute(req, server)));
    slot.GET = slot.HEAD = handler;
    this.record(
      { method: 'GET', path: d.key, controller: 'static', handler: d.dir },
      { kind: 'static' },
    );
    // The bare prefix redirects to the directory, as a subdirectory does.
    const bare = (routes[d.prefix] ??= {});
    if (!bare.GET && !bare.HEAD) {
      const redirect = (ctx: Context) =>
        new Response(null, {
          status: 301,
          headers: { location: `${d.prefix}/${new URL(ctx.req.url, 'http://localhost').search}` },
        });
      const bareInfo: RouteInfo = { ...info, path: d.prefix };
      bare.GET = bare.HEAD =
        this.withMiddleware(
          { methods: ['GET', 'HEAD'], template: d.prefix, controller: undefined },
          bareInfo,
          redirect,
          false,
        ) ?? ((req, server) => redirect(new Context(req, server, bareInfo)));
    }
  }

  /** The route table with each HTML page's GET and HEAD set to `pick(page)`. */
  private withHtml<T>(
    pick: (page: HtmlRoute) => T,
  ): Record<string, Partial<Record<HttpMethod, BunHandler | T>>> {
    const routes = this.routes();
    if (this.htmlRoutes.size === 0) return routes;
    const out: Record<string, Partial<Record<HttpMethod, BunHandler | T>>> = { ...routes };
    for (const [key, page] of this.htmlRoutes) {
      const value = pick(page);
      out[key] = { ...routes[key], GET: value, HEAD: value };
    }
    return out;
  }

  /**
   * useHtml() pages. Bun serves them natively, outside the compiled table, so conflicts are
   * checked here: a GET route, mount, static prefix or gateway on the same path is an
   * error, as is a root static directory holding the base of a wildcard page (root files
   * are served by the 404 handler, which the page would replace). A wildcard page reserves
   * its exclude prefixes and the controller prefixes under it: GETs there go to the route
   * that matched them before (a ':param'), else to the 404 handling.
   */
  private compileHtml(routes: Routes): void {
    const pages = new Map<string, HtmlRoute>();
    this.htmlRoutes = pages;
    if (this.htmlPages.length === 0) return;
    const claimed = (key: string) =>
      routes[key]?.GET !== undefined || routes[key]?.HEAD !== undefined;
    const owner = (key: string) => {
      const e = this.entries.find(
        (x) => x.path === key && (x.method === 'GET' || x.method === '*'),
      );
      if (!e) return 'a route';
      return e.controller === 'static'
        ? `useStaticAssets('${e.handler}')`
        : `${e.controller}.${e.handler}`;
    };
    const add = (key: string, def: HtmlDef) => {
      pages.set(key, { bundle: def.bundle, inProcess: htmlInProcess(def) });
      this.entries.push({
        method: 'GET',
        path: key,
        controller: 'html',
        handler: def.bundle.index,
      });
    };
    for (const def of this.htmlPages) {
      if (claimed(def.path)) {
        throw new Error(
          `useHtml('${def.path}'): GET '${def.path}' is already served by ${owner(def.path)}`,
        );
      }
      // Root static files are served for GETs no route claims, which a wildcard page takes.
      const root = this.statics.find(
        (s) =>
          s.key === undefined &&
          def.base !== undefined &&
          (def.base === '' || existsSync(join(s.dir, def.base))),
      );
      if (root) {
        throw new Error(
          `useHtml('${def.path}') would shadow ${def.base === '' ? 'every file' : `the files under '${def.base}/'`} ` +
            `of useStaticAssets('${root.dir}'). Give the static files a prefix, e.g. { prefix: '/assets' }`,
        );
      }
      add(def.path, def);
    }
    // '/app/*' doesn't match '/app' itself (Bun's rule): serve the page there too, unless taken.
    for (const def of this.htmlPages) {
      if (def.base && !pages.has(def.base) && !claimed(def.base)) add(def.base, def);
    }
    const controllerPrefixes = new Set<string>();
    for (const mod of this.container.modules) {
      for (const c of mod.controllers) {
        // The literal part before any ':param': '/orgs/:id/members' reserves '/orgs'.
        const segs = joinPath(getControllerPrefix(c) ?? '').split('/');
        const at = segs.findIndex((s) => s.startsWith(':'));
        const literal = (at === -1 ? segs : segs.slice(0, at)).join('/');
        if (literal !== '' && literal !== '/') controllerPrefixes.add(literal);
      }
    }
    // A reserved route is literal, so Bun ranks it above ':param' routes that matched these
    // paths before ('/settings' under GET '/:username'). It dispatches to whatever would have
    // answered without it, with that route's params, and to the 404 handling only on no match.
    const before: Routes = Object.fromEntries(
      Object.entries(routes).map(([key, slot]) => [key, { ...slot }]),
    );
    let fallback: Router | undefined;
    const reserved: BunHandler = (req, server) => {
      const match = (fallback ??= new Router(before)).match(req.method, pathnameOf(req.url));
      if (!match) return this.notFoundRoute(req, server);
      Object.defineProperty(req, 'params', { value: match.params, configurable: true });
      return match.handler(req, server);
    };
    const reserve = (key: string, def: HtmlDef) => {
      if (claimed(key)) return; // a route of its own already answers there
      if (pages.has(key)) {
        if (!key.endsWith('/*')) return; // an exact page beats the reservation
        throw new Error(
          `useHtml('${key}') lies inside '${key.slice(0, -2)}', which useHtml('${def.path}') ` +
            'keeps for the JSON 404 (an exclude or a controller prefix)',
        );
      }
      (routes[key] ??= {}).GET = reserved;
      this.entries.push({ method: 'GET', path: key, controller: 'html', handler: 'notFound' });
    };
    for (const def of this.htmlPages) {
      if (def.base === undefined) continue;
      if (controllerPrefixes.has(def.base)) {
        throw new Error(
          `useHtml('${def.path}'): '${def.base}' is a controller prefix, whose unmatched paths ` +
            'keep the JSON 404, so no client-side route would get the page. Move one of them',
        );
      }
      const under = (p: string) => def.base === '' || p.startsWith(`${def.base}/`);
      for (const p of new Set([...def.exclude, ...controllerPrefixes])) {
        if (!under(p)) continue;
        reserve(p, def);
        reserve(`${p}/*`, def);
      }
    }
  }

  /**
   * The 404 handler: app.use() middleware, plus module middleware whose path targets match
   * the request (e.g. a CORS middleware on '*' answers preflights for paths without an
   * OPTIONS route). Class targets never apply: no controller handled the request.
   */
  private compileNotFound(): BunHandler {
    // A root-prefix useStaticAssets() serves files here, for GETs no route claims.
    const roots = this.statics.filter((d) => d.key === undefined).map(serveStatic);
    const last: (ctx: Context) => Response | Promise<Response> =
      roots.length === 0
        ? notFound
        : async (ctx) => {
            for (const serve of roots) {
              const res = await serve(ctx.req);
              if (res) return res;
            }
            return notFound();
          };
    this.notFoundLast = last;
    const plans = new Map<string, BunHandler>();
    const planFor = (method: string): BunHandler => {
      let plan = plans.get(method);
      if (!plan) {
        const info: RouteInfo = {
          controller: notFound,
          handler: 'notFound',
          method,
          path: '*',
          metadata: new Map(),
        };
        const shape: RouteShape = { methods: [method], template: undefined, controller: undefined };
        plan =
          this.withMiddleware(shape, info, last, false) ??
          (last === notFound ? notFound : (req, server) => last(new Context(req, server, info)));
        plans.set(method, plan);
      }
      return plan;
    };
    const built = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'].map(planFor);
    if (built.every((h) => h === notFound)) return notFound;
    return (req, server) => planFor(req.method)(req, server);
  }

  /**
   * Error handling for middleware on 404s and mounts, which belong to no controller module:
   * global filters resolved in the root module, once per compile. A filter that can't be
   * resolved there (it needs a provider root can't see) is skipped for these chains with a
   * warning, rather than failing boot.
   */
  private fallbackErrorHandler(): ReturnType<typeof createErrorHandler> {
    if (this.fallbackErrors) return this.fallbackErrors;
    const filters: ExceptionFilter[] = [];
    for (const f of this.globalFilters) {
      try {
        filters.push(bindFilter(this.root, f));
      } catch (error) {
        const name = typeof f === 'function' ? f.name : (f.constructor?.name ?? 'filter');
        console.warn(
          `[bunavel] Global filter ${name} can't be resolved from the root module (${(error as Error).message}); ` +
            'errors from middleware on 404s and mounts skip it',
        );
      }
    }
    this.fallbackScoped = filters.some(isScoped);
    return (this.fallbackErrors = createErrorHandler(
      filters,
      (e, ctx) => this.onUnhandledError(e, ctx),
      this.mappers,
    ));
  }

  /**
   * Bun.serve's fetch fallback gets a plain Request: no params, no cookies, and cookie
   * changes aren't applied (that's routes-only). Add both so 404 middleware behaves like a route.
   */
  private notFoundFetch(): (req: Request, server: Server<unknown>) => Response | Promise<Response> {
    if (this.notFoundRoute === notFound) return notFound;
    const route = this.notFoundRoute;
    return (req, server) => {
      const cookies = withRouteFields(req, {});
      const out = route(req as BunRequest, server) as Response | Promise<Response>;
      return out instanceof Promise
        ? out.then((r) => withCookies(r, cookies))
        : withCookies(out, cookies);
    };
  }

  private compileMount(m: MountDef, routes: Routes): void {
    // Validate before normalizing: '' or '//' must not silently become a catch-all for every route.
    if (!m.path.startsWith('/') || /\/\/|[*:]/.test(m.path)) {
      throw new Error(
        `Invalid mount path '${m.path}' (by ${m.owner}): use a literal path like '/api/auth', or '/' to serve everything`,
      );
    }
    const base = m.path === '/' ? '' : m.path.replace(/\/$/, '');
    const plain: BunHandler = (req, server) => {
      try {
        const out = m.fetch(req, server);
        return out instanceof Promise ? out.catch(uncaught) : out;
      } catch (error) {
        return uncaught(error);
      }
    };
    const controller = m.controller ?? m.fetch;
    // The mounted handler owns its own errors; middleware errors go through global filters.
    const methods: HttpMethod[] = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];
    const paths = m.exact
      ? base === ''
        ? ['/']
        : [base, `${base}/`]
      : base === ''
        ? ['/', '/*']
        : [base, `${base}/*`];
    for (const path of paths) {
      const slot = (routes[path] ??= {});
      for (const method of methods) {
        if (slot[method])
          throw new Error(
            `Duplicate route ${method} ${path} (mount by ${m.owner} conflicts with an existing route)`,
          );
        const info: RouteInfo = { controller, handler: 'fetch', method, path, metadata: new Map() };
        slot[method] =
          this.withMiddleware(
            { methods: [method], template: path, controller },
            info,
            (ctx) => plain(ctx.req, ctx.server) as Response | Promise<Response>,
            true,
          ) ?? plain;
      }
      this.record(
        { method: '*', path, controller: m.owner, handler: 'fetch' },
        { kind: 'mount', controller: m.controller },
      );
    }
  }

  private compileGatewayRoute(mod: ModuleRef, gatewayClass: Class, routes: Routes): void {
    const def = getGateway(gatewayClass)!;
    // A request-scoped gateway gets one instance per connection, built in the upgrade
    // request's scope (the same instances its guards saw), which lives until the socket closes.
    const binding = mod.binding(gatewayClass as Class<object>);
    const perConnection = binding.scoped;
    const index =
      this.gateways.push(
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
    const guards = [...this.globalGuards, ...classItems('guard')].map((e) =>
      bindGuard(mod, e as Enhancer<CanActivate>),
    );
    const filters = [...classItems('filter'), ...this.globalFilters].map((e) =>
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
      onUnhandled: (e, ctx) => this.onUnhandledError(e, ctx),
      mappers: this.mappers,
      scoped: binding.scoped || guards.some(isScoped) || filters.some(isScoped),
    });
    const slot = (routes[path] ??= {});
    if (slot.GET)
      throw new Error(`Gateway ${gatewayClass.name} conflicts with an existing GET ${path} route`);
    slot.GET = handler;
    this.record(
      { method: 'GET', path, controller: gatewayClass.name, handler: 'websocket' },
      { kind: 'gateway', controller: gatewayClass, guards, metadata },
    );
  }

  private compileController(mod: ModuleRef, controllerClass: Class, routes: Routes): void {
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
    const globalGuards = guardsOf(this.globalGuards);
    const globalInterceptors = interceptorsOf(this.globalInterceptors);
    const globalFilters = filtersOf(this.globalFilters);

    for (const def of getRoutes(controllerClass)) {
      const method = binding.scoped
        ? (controllerClass.prototype as Record<string | symbol, unknown>)[def.key]
        : binding.instance[def.key];
      if (typeof method !== 'function')
        throw new Error(`${controllerClass.name}.${String(def.key)} is not a method`);
      let handler: (ctx: Context) => unknown;
      if (binding.scoped) {
        const get = scopeGetter(binding);
        const key = def.key;
        handler = (ctx) => (get(ctx)[key] as (ctx: Context) => unknown)(ctx);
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
      const middleware = this.planMiddleware({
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
        onUnhandled: (e, ctx) => this.onUnhandledError(e, ctx),
        mappers: this.mappers,
        // A request the selector refuses goes through the normal 404 handling.
        onMismatch: (req, server) => this.notFoundRoute(req, server),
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
      this.record(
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

const notFound = () => Response.json({ statusCode: 404, message: 'Not Found' }, { status: 404 });

type HtmlRoute = { bundle: HTMLBundle; inProcess: BunHandler };
type MountDef = {
  path: string;
  fetch: Mountable['fetch'];
  owner: string;
  controller?: Function;
  /** Only the path itself (and path/), not what's under it. */
  exact?: boolean;
};
type MiddlewarePlan = {
  global: MiddlewareFunction[];
  groups: ResolvedGroup[];
  /** Some group targets specific paths (not just classes or '*'): routes check paths strictly. */
  pathTargeted: boolean;
};

type ResolvedGroup = MiddlewareGroup & {
  fns: MiddlewareFunction[];
  module: string;
  /** Include targets that matched at least one route (the rest get a boot warning). */
  hits: Set<RouteTarget>;
};

function describeTarget(t: RouteTarget): string {
  if (typeof t === 'function') return t.name;
  if (typeof t === 'string') return `'${t}'`;
  return `{ path: '${t.path}'${t.method ? `, method: '${t.method}'` : ''} }`;
}

/** The path of an absolute URL by slicing: Bun builds req.url from an unvalidated Host header. */
function pathnameOf(url: string): string {
  // Bun hands back a relative URL when Host is empty or malformed: never look for a scheme then.
  const scheme = url.startsWith('/') ? -1 : url.indexOf('://');
  const start = url.indexOf('/', scheme === -1 ? 0 : scheme + 3);
  if (start === -1) return '/';
  let end = url.length;
  for (const c of ['?', '#']) {
    const at = url.indexOf(c, start);
    if (at !== -1 && at < end) end = at;
  }
  return url.slice(start, end);
}

/** Give a plain Request the two fields Bun adds to routed requests; returns its cookie map. */
function withRouteFields(request: Request, params: Record<string, string>): Bun.CookieMap {
  const cookies = new Bun.CookieMap(request.headers.get('cookie') ?? '');
  Object.defineProperties(request, {
    params: { value: params, configurable: true },
    cookies: { value: cookies, configurable: true },
  });
  return cookies;
}

/** Bun.serve turns ctx.cookies.set()/delete() into Set-Cookie headers on routes; do the same elsewhere. */
function withCookies(response: Response, cookies: Bun.CookieMap): Response {
  const setCookies = cookies.toSetCookieHeaders();
  if (setCookies.length === 0) return response;
  const headers = new Headers(response.headers);
  for (const c of setCookies) headers.append('set-cookie', c);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

/** A provider that has to be a singleton (mounts, module classes): a clear error otherwise. */
function singleton<T>(mod: ModuleRef, cls: Class<T>, what: string): T {
  try {
    return mod.instantiate(cls);
  } catch (error) {
    if (!(error instanceof RequestScopeRequiredError)) throw error;
    const why =
      error.chain.length > 1
        ? `it injects ${error.chain.slice(1).join(' → ')}`
        : 'it is declared request-scoped';
    throw new Error(
      `${what} ${cls.name} can't be request-scoped (${why}): ` +
        'it is built once at boot. Inject the request-scoped provider where requests are handled instead',
      { cause: error },
    );
  }
}

/** Class → DI instance's use(); instance → its use(); function → itself. */
function toMiddlewareFunction(item: MiddlewareItem, mod: ModuleRef): MiddlewareFunction {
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

const uncaught = (error: unknown) => {
  console.error('[bunavel] Uncaught server error:', error);
  return Response.json({ statusCode: 500, message: 'Internal Server Error' }, { status: 500 });
};

/**
 * Stand-in for the Bun server during app.handle(): no client address, upgrades
 * decline, per-request timeouts are no-ops (there's no socket to time out), and
 * nothing is subscribed to publish to.
 */
const inProcessServer = {
  requestIP: () => null,
  upgrade: () => false,
  timeout: () => {},
  publish: () => 0,
  subscriberCount: () => 0,
  pendingRequests: 0,
  pendingWebSockets: 0,
} satisfies Pick<
  Server<unknown>,
  | 'requestIP'
  | 'upgrade'
  | 'timeout'
  | 'publish'
  | 'subscriberCount'
  | 'pendingRequests'
  | 'pendingWebSockets'
> as unknown as Server<unknown>;

/**
 * Aborted when `app.close()` is called, before shutdown waits for an `init()` still running.
 * A bootstrap hook that waits on something outside the app (a broker, a connection) races
 * it, so a close during boot ends that wait instead of hanging: `inject(SHUTDOWN_SIGNAL)`.
 * The abort reason is the signal name passed to close() (e.g. `'SIGTERM'`), if any.
 */
export const SHUTDOWN_SIGNAL = new InjectionToken<AbortSignal>('SHUTDOWN_SIGNAL');
/** The controller behind SHUTDOWN_SIGNAL, which the Application aborts. Not exported. */
const SHUTDOWN_CONTROLLER = new InjectionToken<AbortController>('SHUTDOWN_CONTROLLER');

/** Framework-provided globals (WsServer, ...), scanned before the app's root module. */
@Module({})
class BunavelCoreModule {}

/**
 * Scan `root` into `container`, resolve every provider, build controllers and module classes,
 * and run onModuleInit. `Bunavel.create()` uses a fresh container; `@bunavel/testing` passes
 * one with overrides set.
 * @internal
 */
export async function bootstrap(
  root: ModuleImport,
  container: Container,
  afterScan?: () => void,
): Promise<ModuleRef> {
  const shutdown = new AbortController();
  await container.scan({
    module: BunavelCoreModule,
    global: true,
    providers: [
      WsServer,
      ErrorMappers,
      { provide: SHUTDOWN_SIGNAL, useValue: shutdown.signal },
      { provide: SHUTDOWN_CONTROLLER, useValue: shutdown },
    ],
    exports: [WsServer, ErrorMappers, SHUTDOWN_SIGNAL, SHUTDOWN_CONTROLLER],
  });
  const rootRef = await container.scan(root);
  // Before anything is built (the testing module checks its overrides here).
  afterScan?.();
  await container.init();
  // Controllers are instantiated eagerly so their onModuleInit runs with providers'
  // (request-scoped ones are built per request instead).
  for (const m of container.modules) for (const c of m.controllers) m.bindingOnce(c);
  // Like Nest, every module class is instantiated and gets lifecycle hooks, in dependency
  // order (imports initialize first and are destroyed last).
  for (const m of container.modules) singleton(m, m.type, 'Module');
  await container.runHook('onModuleInit');
  // From here, a transient fetched outside a request (app.get) belongs to the caller.
  container.trackTransients = false;
  return rootRef;
}

export const Bunavel = {
  async create(root: ModuleImport): Promise<Application> {
    const container = new Container();
    return new Application(container, await bootstrap(root, container));
  },
};

/**
 * Bun.serve silently serves plain HTTP when `tls` has no key or cert (an unset env var, an
 * empty array), and accepts a key without a cert, then fails every handshake. Refuse both.
 */
function checkTls(tls: ListenOptions['tls']): TLSOptions | TLSOptions[] | undefined {
  // Like Bun: no TLS. Lets `tls: useTls && {...}` work.
  if (tls === undefined || tls === null || tls === false) return undefined;
  const entries = Array.isArray(tls) ? tls : [tls];
  if (entries.length === 0) throw new Error('listen({ tls }): the tls array is empty');
  const empty = (v: unknown) =>
    v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0);
  entries.forEach((entry, i) => {
    const at = Array.isArray(tls) ? `tls[${i}]` : 'tls';
    // Typed as an object, but a JS caller can pass anything.
    if (typeof entry !== 'object' || entry === null)
      throw new Error(`listen({ tls }): ${at} must be an object`);
    // Bun's deprecated path options. Refused rather than half-supported: `key: Bun.file(path)`
    // does the same, and an unknown spelling would otherwise surface as "key is missing".
    for (const [old, field] of [
      ['keyFile', 'key'],
      ['certFile', 'cert'],
      ['caFile', 'ca'],
    ] as const) {
      if (entry[old] !== undefined) {
        throw new Error(
          `listen({ tls }): ${at}.${old} is not supported (deprecated in Bun). Use ${field}: Bun.file(path)`,
        );
      }
    }
    for (const field of ['key', 'cert'] as const) {
      const value: unknown = entry[field];
      if (empty(value)) {
        throw new Error(
          `listen({ tls }): ${at}.${field} is missing (an unset environment variable?). Pass the PEM contents: a string, Buffer or Bun.file(path)`,
        );
      }
      // A string is PEM contents; one without a PEM header is almost always a file path.
      for (const v of Array.isArray(value) ? value : [value]) {
        if (typeof v === 'string' && !v.includes('-----BEGIN')) {
          throw new Error(
            // The value itself stays out of the message: it might be key material.
            `listen({ tls }): ${at}.${field} is a string without a PEM header (-----BEGIN ...). For a file path, pass Bun.file(path)`,
          );
        }
      }
    }
  });
  return tls;
}

/**
 * Compiles a gateway's Origin policy into a check. No Origin header (non-browser clients)
 * is always allowed: the check exists to stop browsers opening sockets on another site's behalf.
 */
function originPolicy(
  policy: GatewayOptions['origin'],
  path: string,
): ((req: Request) => boolean) | undefined {
  if (policy === '*') return undefined;
  if (policy === undefined || policy === 'same-host') {
    // Origin's host[:port] must equal the Host header; the scheme is ignored, since a proxy
    // terminating TLS forwards https origins over plain HTTP (Gorilla WebSocket's default).
    let warned = policy !== undefined;
    const deny = (origin: string, host: string | null) => {
      if (!warned) {
        warned = true;
        console.warn(
          `[bunavel] @WebSocketGateway('${path}'): refused Origin ${origin} for Host ${host ?? '(none)'}. ` +
            'The default only allows pages on the same host; set { origin: [...] } to allow others',
        );
      }
      return false;
    };
    return (req) => {
      const origin = req.headers.get('origin');
      if (origin === null) return true;
      // No Host header (an in-process Request for app.handle()): use the URL's host.
      const host = req.headers.get('host') ?? hostOf(req.url);
      if (host === null) return deny(origin, host);
      try {
        const theirs = new URL(origin);
        if (theirs.origin === 'null') return deny(origin, host);
        const ours = new URL(`http://${normalizeHost(host)}`);
        if (ours.username || ours.password || ours.pathname !== '/' || ours.search) {
          return deny(origin, host);
        }
        // Same hostname, and the Origin's effective port (its scheme's default when
        // unspecified) equals the Host's; a Host without a port means a default port.
        const port = theirs.port || (theirs.protocol === 'https:' ? '443' : '80');
        const samePort = ours.port === '' ? theirs.port === '' : port === (ours.port || '80');
        return (theirs.hostname === ours.hostname && samePort) || deny(origin, host);
      } catch {
        return deny(origin, host);
      }
    };
  }
  if (policy === 'same-origin') {
    // Scheme, host and port must all match. Bun derives req.url from the Host header,
    // already lowercased and without a default port.
    return (req) => {
      const origin = req.headers.get('origin');
      if (origin === null) return true;
      const theirs = parseOrigin(origin);
      // Bun builds req.url from an unvalidated Host header, which may not parse: deny, don't 500.
      return theirs !== undefined && theirs === parseOrigin(req.url);
    };
  }
  if (typeof policy === 'function') {
    return (req) => {
      const origin = req.headers.get('origin');
      return origin === null || policy(origin, req) === true;
    };
  }
  // Re-validated here: the array may have been changed since decoration.
  const allowed = new Set(policy.map((o) => normalizeAllowedOrigin(o, path)));
  return (req) => {
    const origin = req.headers.get('origin');
    if (origin === null) return true;
    const theirs = parseOrigin(origin);
    return theirs !== undefined && allowed.has(theirs);
  };
}

function hostOf(url: string): string | null {
  try {
    return new URL(url).host;
  } catch {
    return null;
  }
}

/** A Host header trimmed and lowercased (ports are compared by the caller). */
function normalizeHost(host: string): string {
  return host.trim().toLowerCase();
}

/** Normalized `scheme://host[:port]`, or undefined for `null`/garbage (which then never matches). */
function parseOrigin(value: string): string | undefined {
  try {
    const origin = new URL(value).origin;
    return origin === 'null' ? undefined : origin;
  } catch {
    return undefined;
  }
}
