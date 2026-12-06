import type { RequestScope, Token } from '@bunavel/core';
import type { BunRequest, HTMLBundle, Server } from 'bun';
import type { Mountable } from './http/decorators/mount.decorator';
import type { ErrorMapper } from './http/error-mapping/error-mapper.interface';
import { htmlDef } from './http/html/html';
import type { HtmlOptions } from './http/html/html.interface';
import type { CanActivate } from './http/interfaces/can-activate.interface';
import type { Enhancer } from './http/interfaces/enhancer.interface';
import type { ExceptionFilter } from './http/interfaces/exception-filter.interface';
import type { Interceptor } from './http/interfaces/interceptor.interface';
import { checkItem } from './http/middleware/middleware-consumer';
import type { MiddlewareItem } from './http/middleware/middleware.interface';
import { Router, type Routes } from './http/router/router';
import { staticDef } from './http/static/static-def';
import type { StaticAssetsOptions } from './http/static/static.interface';
import type { RouteDefinition, RouteEntry } from './interfaces/route-definition.interface';
import { checkTls, type ListenOptions } from './listen';
import { ApplicationShutdown } from './shutdown/application-shutdown';
import { inProcessServer } from './utils/in-process-server';
import { uncaught } from './utils/uncaught';
import { withCookies } from './utils/with-cookies';
import { withRouteFields } from './utils/with-route-fields';
import { createWebSocketHandler } from './ws/gateway/websocket-handler';
import { WsServer } from './ws/server';

export class Application extends ApplicationShutdown {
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
}
