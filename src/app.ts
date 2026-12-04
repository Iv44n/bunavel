import type { Server } from 'bun';
import { Container, type ModuleRef } from './di/container';
import type { ModuleImport } from './di/module';
import type { Class, Provider, Token } from './di/tokens';
import { compileRoute, NO_RESPONSE, type BunHandler } from './http/compiler';
import type { Context } from './http/context';
import { getControllerPrefix, getEnhancers, getRoutes, type EnhancerDef } from './http/decorators';
import type { CanActivate, Enhancer, ExceptionFilter, HttpMethod, Interceptor } from './http/types';
import type { SocketData } from './ws/client';
import { getGateway, getMessages } from './ws/decorators';
import { compileGateway, createWebSocketHandler, type CompiledGateway } from './ws/gateway';
import { WsServer } from './ws/server';
import { Module } from './di/module';

export interface OnModuleInit {
  onModuleInit(): unknown;
}
export interface OnApplicationBootstrap {
  onApplicationBootstrap(): unknown;
}
export interface OnApplicationShutdown {
  onApplicationShutdown(signal?: string): unknown;
}

export interface ListenOptions {
  port?: number;
  hostname?: string;
  /** Default true. Lets several processes share a port (one per core). */
  reusePort?: boolean;
}

export interface RouteEntry {
  method: HttpMethod;
  path: string;
  controller: string;
  handler: string;
}

type Routes = Record<string, Partial<Record<HttpMethod, BunHandler>>>;

function has<K extends string>(obj: unknown, key: K): obj is Record<K, (...args: unknown[]) => unknown> {
  return typeof obj === 'object' && obj !== null && typeof (obj as Record<string, unknown>)[key] === 'function';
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
  private readonly entries: RouteEntry[] = [];
  private readonly gateways: CompiledGateway[] = [];
  private maxPayloadLength: number | undefined;
  private shuttingDown = false;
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

  /** The compiled route table: exactly what gets handed to Bun.serve({ routes }). */
  routes(): Routes {
    return (this.routeTable ??= this.compile());
  }

  routeList(): readonly RouteEntry[] {
    this.routes();
    return this.entries;
  }

  async listen(portOrOptions: number | ListenOptions = 3000): Promise<Server<unknown>> {
    const opts = typeof portOrOptions === 'number' ? { port: portOrOptions } : portOrOptions;
    const base = {
      port: opts.port ?? 3000,
      hostname: opts.hostname,
      reusePort: opts.reusePort ?? true,
      routes: this.routes(),
      fetch: () => Response.json({ statusCode: 404, message: 'Not Found' }, { status: 404 }),
      error: (error: Error) => {
        console.error('[bunavel] Uncaught server error:', error);
        return Response.json({ statusCode: 500, message: 'Internal Server Error' }, { status: 500 });
      },
    };
    const wsServer = this.root.get(WsServer) as WsServer;
    // Always configured: an idle websocket handler costs nothing until a gateway upgrades.
    this.server = Bun.serve({
      ...base,
      websocket: createWebSocketHandler(this.gateways, wsServer, (e, where) => console.error(`[bunavel] Unhandled error in ${where}:`, e), {
        maxPayloadLength: this.maxPayloadLength,
      }),
    }) as Server<unknown>;
    wsServer.attach(this.server);
    for (const m of this.container.modules) {
      for (const i of m.instances()) if (has(i, 'onApplicationBootstrap')) await i.onApplicationBootstrap();
    }
    return this.server;
  }

  enableShutdownHooks(signals: NodeJS.Signals[] = ['SIGTERM', 'SIGINT']): this {
    for (const s of signals) {
      process.once(s, () => {
        void this.close(s).then(() => process.exit(0));
      });
    }
    return this;
  }

  async close(signal?: string): Promise<void> {
    if (this.shuttingDown) return;
    this.shuttingDown = true;
    await this.server?.stop();
    (this.root.get(WsServer) as WsServer).attach(undefined);
    // Reverse dependency order: importers shut down before the modules they use.
    for (const m of [...this.container.modules].reverse()) {
      for (const i of m.instances()) if (has(i, 'onApplicationShutdown')) await i.onApplicationShutdown(signal);
    }
  }

  private compile(): Routes {
    const routes: Routes = {};
    for (const mod of this.container.modules) {
      for (const controllerClass of mod.controllers) {
        this.compileController(mod, controllerClass, routes);
      }
      for (const record of mod.records.values()) {
        if (typeof record.token === 'function' && getGateway(record.token)) this.compileGatewayRoute(mod, record.token as Class, routes);
      }
    }
    return routes;
  }

  private compileGatewayRoute(mod: ModuleRef, gatewayClass: Class, routes: Routes): void {
    const def = getGateway(gatewayClass)!;
    const instance = mod.get(gatewayClass) as object;
    const index = this.gateways.push(compileGateway(instance, getMessages(gatewayClass))) - 1;
    if (def.options.maxPayloadLength) this.maxPayloadLength = Math.max(this.maxPayloadLength ?? 0, def.options.maxPayloadLength);

    const path = joinPath(def.path);
    const guards = getEnhancers(gatewayClass)
      .filter((e) => e.key === undefined && e.kind === 'guard')
      .flatMap((e) => e.items)
      .map((g) => (typeof g === 'function' ? (mod.instantiate(g as Class<CanActivate>) as CanActivate) : (g as CanActivate)));

    // The upgrade is an ordinary GET route, so guards (auth, rate limits) run on
    // the upgrade request and can reject with a normal HTTP error response.
    const handler = compileRoute({
      info: { controller: gatewayClass, handler: 'upgrade', method: 'GET', path, metadata: new Map() },
      handler: (ctx) => {
        const data: SocketData = { gateway: index, client: undefined, state: ctx.state, url: ctx.req.url };
        return ctx.server.upgrade(ctx.req, { data }) ? NO_RESPONSE : new Response('Expected a WebSocket upgrade', { status: 426 });
      },
      schemas: undefined,
      guards,
      interceptors: [],
      filters: [],
      onUnhandled: (e, ctx) => this.onUnhandledError(e, ctx),
    });
    const slot = (routes[path] ??= {});
    if (slot.GET) throw new Error(`Gateway ${gatewayClass.name} conflicts with an existing GET ${path} route`);
    slot.GET = handler;
    this.entries.push({ method: 'GET', path, controller: gatewayClass.name, handler: 'websocket' });
  }

  private compileController(mod: ModuleRef, controllerClass: Class, routes: Routes): void {
    const prefix = getControllerPrefix(controllerClass);
    if (prefix === undefined) throw new Error(`${controllerClass.name} is listed in controllers but has no @Controller()`);

    const instance = mod.instantiate(controllerClass) as Record<string | symbol, unknown>;
    const enhancers = getEnhancers(controllerClass);
    const resolve = <T>(items: unknown[]): T[] =>
      items.map((e) => (typeof e === 'function' ? (mod.instantiate(e as Class<T>) as T) : (e as T)));
    const pick = (defs: EnhancerDef[], kind: EnhancerDef['kind']) => defs.filter((d) => d.kind === kind).flatMap((d) => d.items);

    const classDefs = enhancers.filter((e) => e.key === undefined);
    const globalGuards = resolve<CanActivate>(this.globalGuards);
    const globalInterceptors = resolve<Interceptor>(this.globalInterceptors);
    const globalFilters = resolve<ExceptionFilter>(this.globalFilters);

    for (const def of getRoutes(controllerClass)) {
      const method = instance[def.key];
      if (typeof method !== 'function') throw new Error(`${controllerClass.name}.${String(def.key)} is not a method`);

      const methodDefs = enhancers.filter((e) => e.key === def.key);
      const path = joinPath(prefix, def.path);
      const metadata = new Map(
        [...pick(classDefs, 'metadata'), ...pick(methodDefs, 'metadata')] as Array<[unknown, unknown]>,
      );

      const handler = compileRoute({
        info: { controller: controllerClass, handler: String(def.key), method: def.method, path, metadata },
        handler: method.bind(instance) as (ctx: Context) => unknown,
        schemas: def.schemas,
        guards: [...globalGuards, ...resolve<CanActivate>(pick(classDefs, 'guard')), ...resolve<CanActivate>(pick(methodDefs, 'guard'))],
        interceptors: [
          ...globalInterceptors,
          ...resolve<Interceptor>(pick(classDefs, 'interceptor')),
          ...resolve<Interceptor>(pick(methodDefs, 'interceptor')),
        ],
        filters: [...resolve<ExceptionFilter>(pick(methodDefs, 'filter')), ...resolve<ExceptionFilter>(pick(classDefs, 'filter')), ...globalFilters],
        onUnhandled: (e, ctx) => this.onUnhandledError(e, ctx),
      });

      const slot = (routes[path] ??= {});
      if (slot[def.method]) throw new Error(`Duplicate route ${def.method} ${path} (in ${controllerClass.name}.${String(def.key)})`);
      slot[def.method] = handler;
      this.entries.push({ method: def.method, path, controller: controllerClass.name, handler: String(def.key) });
    }
  }
}

/** Framework-provided globals (WsServer, ...), scanned before the app's root module. */
@Module({})
class BunavelCoreModule {}

async function boot(root: ModuleImport, overrides?: Map<Token, Provider>): Promise<Application> {
  const container = new Container();
  if (overrides) container.setOverrides(overrides);
  await container.scan({ module: BunavelCoreModule, global: true, providers: [WsServer], exports: [WsServer] });
  const rootRef = await container.scan(root);
  await container.init();
  // Controllers are instantiated eagerly so their onModuleInit runs with providers'.
  for (const m of container.modules) for (const c of m.controllers) m.instantiate(c);
  for (const m of container.modules) {
    for (const i of m.instances()) if (has(i, 'onModuleInit')) await i.onModuleInit();
  }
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
          useValue: (value: T) => (overrides.set(token, { provide: token, useValue: value }), builder),
          useClass: (cls: Class<T>) => (overrides.set(token, { provide: token, useClass: cls }), builder),
          useFactory: (factory: () => T | Promise<T>) => (overrides.set(token, { provide: token, useFactory: factory }), builder),
        };
      },
      compile: () => boot(root, overrides),
    };
    return builder;
  },
};
