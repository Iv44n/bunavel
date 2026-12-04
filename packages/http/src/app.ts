import type { BunRequest, Server } from 'bun';
import { type ModuleRef } from '@bunavel/core';
import { Container } from '@bunavel/core/internal';
import type { ModuleImport } from '@bunavel/core';
import type { Class, Provider, Token } from '@bunavel/core';
import { compileRoute, NO_RESPONSE, type BunHandler } from './http/compiler';
import { Router, type Routes } from './http/router';
import type { Context } from './http/context';
import {
  getControllerPrefix,
  getEnhancers,
  getRoutes,
  isMount,
  type EnhancerDef,
  type Mountable,
} from './http/decorators';
import type { CanActivate, Enhancer, ExceptionFilter, HttpMethod, Interceptor } from './http/types';
import type { SocketData } from './ws/client';
import {
  getGateway,
  getMessages,
  normalizeAllowedOrigin,
  type GatewayOptions,
} from './ws/decorators';
import {
  compileGateway,
  createWebSocketHandler,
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
}

export interface RouteEntry {
  method: HttpMethod | '*';
  path: string;
  controller: string;
  handler: string;
}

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
  private server: Server<unknown> | undefined;
  private routeTable: Routes | undefined;
  private router: Router | undefined;
  private readonly entries: RouteEntry[] = [];
  private readonly mounts: Array<{ path: string; fetch: Mountable['fetch']; owner: string }> = [];
  private readonly gateways: CompiledGateway[] = [];
  private ws: WebSocketRuntime | undefined;
  private initializing: Promise<void> | undefined;
  private closing: Promise<void> | undefined;
  /** How long close() waits for in-flight requests before forcing connections shut. */
  shutdownTimeout = 10_000;
  onUnhandledError: (error: unknown, ctx: Context) => void = (error, ctx) => {
    console.error(`[bunavel] Unhandled error in ${ctx.route.method} ${ctx.route.path}:`, error);
  };

  constructor(
    private readonly container: Container,
    private readonly root: ModuleRef,
  ) {}

  /** Resolve a provider from the root module (or anywhere it can see). */
  get<T>(token: Token<T>): T {
    return this.root.get(token) as T;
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
   * Serve every method under `path` (and `path/*`) with a fetch-style handler:
   * Better Auth's `auth.handler`, a Hono app's `app.fetch`, etc. Call before
   * listen()/init(). Mounted handlers bypass guards, interceptors and filters.
   */
  mount(path: string, fetch: Mountable['fetch']): this {
    if (this.routeTable)
      throw new Error(`mount('${path}') must be called before listen(), init() or handle()`);
    this.mounts.push({ path, fetch, owner: 'mount' });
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
    const match = (this.router ??= new Router(this.routes())).match(request.method, url.pathname);
    if (!match) return notFound();
    // Give the plain Request the two fields Bun adds to routed requests.
    const cookies = new Bun.CookieMap(request.headers.get('cookie') ?? '');
    Object.defineProperties(request, {
      params: { value: match.params, configurable: true },
      cookies: { value: cookies, configurable: true },
    });
    let response: Response | undefined;
    try {
      response = await match.handler(request as BunRequest, inProcessServer);
    } catch (error) {
      // Bun still applies cookie changes to its error response; so do we.
      response = uncaught(error);
    }
    if (!response) return new Response('Expected a WebSocket upgrade', { status: 426 });
    // Bun.serve turns ctx.cookies.set()/delete() into Set-Cookie headers; do the same.
    const setCookies = cookies.toSetCookieHeaders();
    if (setCookies.length > 0 || request.method === 'HEAD') {
      const headers = new Headers(response.headers);
      for (const c of setCookies) headers.append('set-cookie', c);
      response = new Response(request.method === 'HEAD' ? null : response.body, {
        status: response.status,
        statusText: response.statusText,
        headers,
      });
    }
    return response;
  }

  /** The compiled route table: exactly what gets handed to Bun.serve({ routes }). */
  routes(): Routes {
    return (this.routeTable ??= this.compile());
  }

  routeList(): readonly RouteEntry[] {
    this.routes();
    return this.entries;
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
      routes: this.routes(),
      fetch: notFound,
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
   * Nest's order: onModuleDestroy → beforeApplicationShutdown → stop the server →
   * onApplicationShutdown. Each phase runs in reverse construction order
   * (dependents before dependencies), and a throwing hook never skips the rest.
   * Work that needs open connections (draining jobs) belongs in
   * beforeApplicationShutdown; closing connections belongs in onApplicationShutdown.
   */
  private async shutdown(signal?: string): Promise<void> {
    // Let an in-flight init()/listen() settle first, so it can't bind a port after we stop.
    await this.initializing?.catch(() => {});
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
    // Start clean so a retry after a failed compile can't duplicate entries.
    this.entries.length = 0;
    this.gateways.length = 0;
    const routes: Routes = {};
    const mounts = [...this.mounts];
    for (const mod of this.container.modules) {
      for (const controllerClass of mod.controllers) {
        this.compileController(mod, controllerClass, routes);
      }
      for (const record of mod.records.values()) {
        if (typeof record.token !== 'function') continue;
        if (getGateway(record.token)) this.compileGatewayRoute(mod, record.token as Class, routes);
        else if (isMount(record.token)) {
          const instance = mod.get(record.token as Class<Mountable>);
          if (!instance) throw new Error(`Mount ${record.token.name} could not be resolved`);
          if (instance.path !== null)
            mounts.push({
              path: instance.path,
              fetch: (req) => instance.fetch(req),
              owner: record.token.name,
            });
        }
      }
    }
    for (const m of mounts) this.compileMount(m, routes);
    return routes;
  }

  private compileMount(
    m: { path: string; fetch: Mountable['fetch']; owner: string },
    routes: Routes,
  ): void {
    // Validate before normalizing: '' or '//' must not silently become a catch-all for every route.
    if (!m.path.startsWith('/') || /\/\/|[*:]/.test(m.path)) {
      throw new Error(
        `Invalid mount path '${m.path}' (by ${m.owner}): use a literal path like '/api/auth', or '/' to serve everything`,
      );
    }
    const base = m.path === '/' ? '' : m.path.replace(/\/$/, '');
    const handler: BunHandler = (req) => {
      try {
        const out = m.fetch(req);
        return out instanceof Promise ? out.catch(uncaught) : out;
      } catch (error) {
        return uncaught(error);
      }
    };
    const methods: HttpMethod[] = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];
    for (const path of base === '' ? ['/', '/*'] : [base, `${base}/*`]) {
      const slot = (routes[path] ??= {});
      for (const method of methods) {
        if (slot[method])
          throw new Error(
            `Duplicate route ${method} ${path} (mount by ${m.owner} conflicts with an existing route)`,
          );
        slot[method] = handler;
      }
      this.entries.push({ method: '*', path, controller: m.owner, handler: 'fetch' });
    }
  }

  private compileGatewayRoute(mod: ModuleRef, gatewayClass: Class, routes: Routes): void {
    const def = getGateway(gatewayClass)!;
    const instance = mod.get(gatewayClass) as object;
    const index =
      this.gateways.push(
        compileGateway(instance, getMessages(gatewayClass), def.options.maxPayloadLength),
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
    const resolve = <T>(items: unknown[]): T[] =>
      items.map((e) =>
        typeof e === 'function' ? (mod.instantiate(e as Class<T>) as T) : (e as T),
      );
    const classItems = (kind: EnhancerDef['kind']) =>
      enhancers.filter((e) => e.key === undefined && e.kind === kind).flatMap((e) => e.items);
    // Global guards protect gateways too, so a global auth guard can't be bypassed by connecting over WebSocket.
    const guards = [
      ...resolve<CanActivate>(this.globalGuards),
      ...resolve<CanActivate>(classItems('guard')),
    ];
    const filters = [
      ...resolve<ExceptionFilter>(classItems('filter')),
      ...resolve<ExceptionFilter>(this.globalFilters),
    ];

    // The upgrade is an ordinary GET route, so guards (auth, rate limits) run on
    // the upgrade request and can reject with a normal HTTP error response.
    const handler = compileRoute({
      info: {
        controller: gatewayClass,
        handler: 'upgrade',
        method: 'GET',
        path,
        metadata: new Map(classItems('metadata') as Array<[unknown, unknown]>),
      },
      handler: (ctx) => {
        // Browsers don't apply the same-origin policy to WebSocket handshakes: check Origin
        // before upgrading so another site can't ride the user's cookies (CSWSH).
        if (allowOrigin && !allowOrigin(ctx.req))
          return new Response('Origin not allowed', { status: 403 });
        const data: SocketData = {
          gateway: index,
          client: undefined,
          state: ctx.state,
          url: ctx.req.url,
        };
        return ctx.server.upgrade(ctx.req, { data })
          ? NO_RESPONSE
          : new Response('Expected a WebSocket upgrade', { status: 426 });
      },
      schemas: undefined,
      guards,
      interceptors: [],
      filters,
      onUnhandled: (e, ctx) => this.onUnhandledError(e, ctx),
    });
    const slot = (routes[path] ??= {});
    if (slot.GET)
      throw new Error(`Gateway ${gatewayClass.name} conflicts with an existing GET ${path} route`);
    slot.GET = handler;
    this.entries.push({ method: 'GET', path, controller: gatewayClass.name, handler: 'websocket' });
  }

  private compileController(mod: ModuleRef, controllerClass: Class, routes: Routes): void {
    const prefix = getControllerPrefix(controllerClass);
    if (prefix === undefined)
      throw new Error(`${controllerClass.name} is listed in controllers but has no @Controller()`);

    const instance = mod.instantiate(controllerClass) as Record<string | symbol, unknown>;
    const enhancers = getEnhancers(controllerClass);
    const resolve = <T>(items: unknown[]): T[] =>
      items.map((e) =>
        typeof e === 'function' ? (mod.instantiate(e as Class<T>) as T) : (e as T),
      );
    const pick = (defs: EnhancerDef[], kind: EnhancerDef['kind']) =>
      defs.filter((d) => d.kind === kind).flatMap((d) => d.items);

    const classDefs = enhancers.filter((e) => e.key === undefined);
    const globalGuards = resolve<CanActivate>(this.globalGuards);
    const globalInterceptors = resolve<Interceptor>(this.globalInterceptors);
    const globalFilters = resolve<ExceptionFilter>(this.globalFilters);

    for (const def of getRoutes(controllerClass)) {
      const method = instance[def.key];
      if (typeof method !== 'function')
        throw new Error(`${controllerClass.name}.${String(def.key)} is not a method`);

      const methodDefs = enhancers.filter((e) => e.key === def.key);
      const path = joinPath(prefix, def.path);
      const metadata = new Map([
        ...pick(classDefs, 'metadata'),
        ...pick(methodDefs, 'metadata'),
      ] as Array<[unknown, unknown]>);

      const handler = compileRoute({
        info: {
          controller: controllerClass,
          handler: String(def.key),
          method: def.method,
          path,
          metadata,
        },
        handler: method.bind(instance) as (ctx: Context) => unknown,
        schemas: def.schemas,
        guards: [
          ...globalGuards,
          ...resolve<CanActivate>(pick(classDefs, 'guard')),
          ...resolve<CanActivate>(pick(methodDefs, 'guard')),
        ],
        interceptors: [
          ...globalInterceptors,
          ...resolve<Interceptor>(pick(classDefs, 'interceptor')),
          ...resolve<Interceptor>(pick(methodDefs, 'interceptor')),
        ],
        filters: [
          ...resolve<ExceptionFilter>(pick(methodDefs, 'filter')),
          ...resolve<ExceptionFilter>(pick(classDefs, 'filter')),
          ...globalFilters,
        ],
        onUnhandled: (e, ctx) => this.onUnhandledError(e, ctx),
      });

      const slot = (routes[path] ??= {});
      if (slot[def.method])
        throw new Error(
          `Duplicate route ${def.method} ${path} (in ${controllerClass.name}.${String(def.key)})`,
        );
      slot[def.method] = handler;
      this.entries.push({
        method: def.method,
        path,
        controller: controllerClass.name,
        handler: String(def.key),
      });
    }
  }
}

const notFound = () => Response.json({ statusCode: 404, message: 'Not Found' }, { status: 404 });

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

/** Framework-provided globals (WsServer, ...), scanned before the app's root module. */
@Module({})
class BunavelCoreModule {}

async function boot(root: ModuleImport, overrides?: Map<Token, Provider>): Promise<Application> {
  const container = new Container();
  if (overrides) container.setOverrides(overrides);
  await container.scan({
    module: BunavelCoreModule,
    global: true,
    providers: [WsServer],
    exports: [WsServer],
  });
  const rootRef = await container.scan(root);
  await container.init();
  // Controllers are instantiated eagerly so their onModuleInit runs with providers'.
  for (const m of container.modules) for (const c of m.controllers) m.instantiate(c);
  await container.runHook('onModuleInit');
  return new Application(container, rootRef);
}

export const Bunavel = {
  create: (root: ModuleImport) => boot(root),
};

/** Nest-style testing module: override providers before anything is instantiated. */
export const Test = {
  createTestingModule(root: ModuleImport) {
    const overrides = new Map<Token, Provider>();
    const builder = {
      overrideProvider<T>(token: Token<T>) {
        return {
          useValue: (value: T) => (
            overrides.set(token, { provide: token, useValue: value }),
            builder
          ),
          useClass: (cls: Class<T>) => (
            overrides.set(token, { provide: token, useClass: cls }),
            builder
          ),
          useFactory: (factory: () => T | Promise<T>) => (
            overrides.set(token, { provide: token, useFactory: factory }),
            builder
          ),
        };
      },
      compile: () => boot(root, overrides),
    };
    return builder;
  },
};

/**
 * Compiles a gateway's Origin policy into a check. No Origin header (non-browser clients)
 * is always allowed: the check exists to stop browsers opening sockets on another site's behalf.
 */
function originPolicy(
  policy: GatewayOptions['origin'],
  path: string,
): ((req: Request) => boolean) | undefined {
  if (policy === undefined || policy === '*') return undefined;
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

/** Normalized `scheme://host[:port]`, or undefined for `null`/garbage (which then never matches). */
function parseOrigin(value: string): string | undefined {
  try {
    const origin = new URL(value).origin;
    return origin === 'null' ? undefined : origin;
  } catch {
    return undefined;
  }
}
