import type { Server } from 'bun';
import { Container, type ModuleRef } from './di/container';
import type { ModuleImport } from './di/module';
import type { Class, Provider, Token } from './di/tokens';
import { compileRoute, type BunHandler } from './http/compiler';
import type { Context } from './http/context';
import { getControllerPrefix, getEnhancers, getRoutes, type EnhancerDef } from './http/decorators';
import type { CanActivate, Enhancer, ExceptionFilter, HttpMethod, Interceptor } from './http/types';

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
    this.server = Bun.serve({
      port: opts.port ?? 3000,
      hostname: opts.hostname,
      reusePort: opts.reusePort ?? true,
      routes: this.routes(),
      fetch: () => Response.json({ statusCode: 404, message: 'Not Found' }, { status: 404 }),
      error: (error) => {
        console.error('[bunavel] Uncaught server error:', error);
        return Response.json({ statusCode: 500, message: 'Internal Server Error' }, { status: 500 });
      },
    });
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
    }
    return routes;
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

async function boot(root: ModuleImport, overrides?: Map<Token, Provider>): Promise<Application> {
  const container = new Container();
  if (overrides) container.setOverrides(overrides);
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
