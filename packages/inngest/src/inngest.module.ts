import {
  inject,
  InjectionToken,
  Module,
  ModuleRef,
  type DynamicModule,
  type ModuleImport,
  type Token,
} from '@bunavel/core';
import type { Server } from 'bun';
import { Mount, type Mountable } from '@bunavel/http';
import type { InngestFunction, RegisterOptions } from 'inngest';
import { serve } from 'inngest/bun';
import { Inngest, type InngestClientOptions } from './client';
import { getInngestFunctions } from './decorators';

type Awaitable<T> = T | Promise<T>;

export interface InngestModuleOptions extends InngestClientOptions {
  /**
   * Where the SDK's serve handler is mounted (GET introspection, POST runs, PUT sync).
   * Default `'/api/inngest'`. `null` mounts nothing (an app that only sends events).
   */
  path?: string | null;
  /**
   * Functions made with `inngest.createFunction(...)`, served alongside the
   * `@InngestFunction` methods. Create them on a client with the same `id`.
   */
  functions?: readonly InngestFunction.Any[];
  /**
   * Options for the SDK's `serve()`. Set `serveOrigin` (e.g. `'https://api.example.com'`) in
   * production, so the URL Inngest is given comes from config rather than the request's
   * Host header, with the right scheme behind a TLS proxy. `enableUnauthedSync` is false
   * unless set here or `INNGEST_ENABLE_UNAUTHED_SYNC` is `true` or `1` (the SDK defaults it to true).
   */
  serve?: RegisterOptions;
  /**
   * The app's `listen({ idleTimeout })` in seconds (default 10, Bun's default). Runs lift the
   * idle timeout while a step executes, then set it back to this on the keep-alive socket.
   */
  idleTimeout?: number;
}

export const INNGEST_OPTIONS = new InjectionToken<InngestModuleOptions>('INNGEST_OPTIONS');

/**
 * Every function this app serves: the `functions` option and the `@InngestFunction`
 * methods, collected at bootstrap. The serve handler is built from them then.
 */
export class InngestRegistry {
  private readonly moduleRef = inject(ModuleRef);
  private readonly options = inject(INNGEST_OPTIONS);
  private readonly client = inject(Inngest);
  private readonly byId = new Map<string, InngestFunction.Any>();
  private handler: ((req: Request) => Promise<Response>) | undefined;

  /** The served functions, in registration order. */
  list(): InngestFunction.Any[] {
    return [...this.byId.values()];
  }

  /** A served function by its `id` (without the app prefix). */
  get(id: string): InngestFunction.Any | undefined {
    return this.byId.get(id);
  }

  /** The SDK's serve handler; mounted at `path` unless that is null. */
  fetch(req: Request): Promise<Response> {
    if (!this.handler)
      return Promise.resolve(
        Response.json(
          { message: 'Inngest functions are registered at bootstrap (app.init() / app.listen())' },
          { status: 503 },
        ),
      );
    // The SDK resolves req.url against `https://${Host}`, which throws without a Host header
    // (in-process app.handle() requests): give it the URL's own host.
    if (!req.headers.has('host')) {
      const headers = new Headers(req.headers);
      headers.set('host', new URL(req.url).host);
      req = new Request(req, { headers });
    }
    return this.handler(req);
  }

  onApplicationBootstrap(): void {
    if (this.handler) return;
    const owners = new Map<string, string>();
    const functions: InngestFunction.Any[] = [];
    const add = (fn: InngestFunction.Any, owner: string) => {
      const id = fn.opts.id;
      const previous = owners.get(id);
      if (previous !== undefined)
        throw new Error(
          `Duplicate Inngest function id "${id}": ${previous} and ${owner}. Function ids must be unique within an app`,
        );
      owners.set(id, owner);
      functions.push(fn);
    };

    (this.options.functions ?? []).forEach((fn, i) => {
      if (!fn || typeof fn.opts?.id !== 'string')
        throw new Error(
          `InngestModule: functions[${i}] is not an Inngest function (make it with inngest.createFunction())`,
        );
      add(fn, `functions[${i}]`);
    });

    const seen = new Set<object>();
    for (const mod of this.moduleRef.container.modules) {
      // A function needs one long-lived instance: fail boot rather than silently never serve it.
      for (const { cls, reason } of mod.nonSingletons()) {
        const def = getInngestFunctions(cls)[0];
        if (def)
          throw new Error(
            `@InngestFunction('${def.config.id}') on ${cls.name}.${String(def.key)}, but ${cls.name} is ${reason}. ` +
              'Inngest functions need a singleton: move the function to a class without request-scoped dependencies',
          );
      }
      for (const instance of mod.instances()) {
        if (typeof instance !== 'object' || instance === null || seen.has(instance)) continue;
        seen.add(instance);
        const ctor = (instance as { constructor?: unknown }).constructor;
        // Null-prototype values (a module namespace as useValue) have no constructor.
        if (typeof ctor !== 'function') continue;
        for (const def of getInngestFunctions(ctor)) {
          const method = (instance as Record<string | symbol, unknown>)[def.key];
          if (typeof method !== 'function') continue;
          const owner = `${ctor.name}.${String(def.key)}`;
          // Check before createFunction(), which would quietly replace the earlier definition.
          const previous = owners.get(def.config.id);
          if (previous !== undefined)
            throw new Error(
              `Duplicate Inngest function id "${def.config.id}": ${previous} and ${owner}. Function ids must be unique within an app`,
            );
          // Triggers may be a readonly tuple (from `const` inference); the SDK only reads them.
          const config = def.config as Parameters<Inngest['createFunction']>[0];
          const fn = this.client.createFunction(config, (ctx: unknown) =>
            Reflect.apply(method, instance, [ctx]),
          ) as unknown as InngestFunction.Any;
          add(fn, owner);
        }
      }
    }

    // Only after every check passed, so a failed boot can be retried cleanly.
    for (const fn of functions) this.byId.set(fn.opts.id, fn);
    this.handler = serve({
      ...this.options.serve,
      // The SDK accepts unsigned PUTs in cloud mode by default and registers the URL built
      // from the request's Host: anyone could point Inngest at another host. Only signed
      // requests (Inngest Cloud's syncs are signed) get through unless the app opts in.
      // Always an explicit boolean: the SDK treats an env value it can't parse ("", "yes")
      // as unset and defaults to true.
      enableUnauthedSync:
        this.options.serve?.enableUnauthedSync ??
        envOptIn(process.env.INNGEST_ENABLE_UNAUTHED_SYNC),
      client: this.client,
      functions,
    });
  }
}

/** Mounts the serve handler at `options.path`: exactly that path, nothing under it. */
@Mount()
class InngestMount implements Mountable {
  private readonly options = inject(INNGEST_OPTIONS);
  private readonly registry = inject(InngestRegistry);
  readonly exact = true;
  get path(): string | null {
    return this.options.path === undefined ? '/api/inngest' : this.options.path;
  }
  async fetch(req: Request, server: Server<unknown>): Promise<Response> {
    let forward = req;
    if (req.body) {
      // Read the whole body while Bun's idleTimeout still applies, so a stalled upload is reset.
      let body: ArrayBuffer;
      try {
        body = await req.arrayBuffer();
      } catch (error) {
        // The client went away (or idleTimeout reset it) mid-upload: nobody reads this reply.
        if (req.signal.aborted || (error instanceof Error && error.name === 'AbortError'))
          return new Response(null, { status: 400 });
        throw error; // e.g. middleware already read the body
      }
      forward = new Request(req.url, { method: req.method, headers: req.headers, body });
    }
    // Only POSTs run steps, which may take far longer than idleTimeout with nothing written
    // until they return: don't let Bun reset them (Inngest times steps out itself).
    if (req.method !== 'POST') return this.registry.fetch(forward);
    server.timeout(req, 0);
    try {
      return await this.registry.fetch(forward);
    } finally {
      // The timeout stays on the keep-alive socket after the response: restore it.
      server.timeout(req, this.options.idleTimeout ?? 10);
    }
  }
}

/** Opt in only on an explicit `true`/`1`; anything else (unset, "", "yes", "false") is false. */
function envOptIn(value: string | undefined): boolean {
  const v = value?.trim().toLowerCase();
  return v === 'true' || v === '1';
}

function clientOptions(options: InngestModuleOptions): InngestClientOptions {
  const {
    path: _path,
    functions: _functions,
    serve: _serve,
    idleTimeout: _idleTimeout,
    ...rest
  } = options;
  return rest;
}

const providers = [
  {
    provide: Inngest,
    useFactory: (o: InngestModuleOptions) => {
      if (typeof o?.id !== 'string' || o.id === '')
        throw new Error('InngestModule: `id` (your app id, e.g. "my-app") is required');
      return new Inngest(clientOptions(o));
    },
    inject: [INNGEST_OPTIONS],
  },
  InngestRegistry,
  InngestMount,
];
const exports = [Inngest, InngestRegistry, INNGEST_OPTIONS];

/**
 * Inngest for the whole app: `inject(Inngest)` anywhere to send events, and every
 * `@InngestFunction` method (plus `functions`) served at `path` (default `/api/inngest`).
 */
@Module({})
export class InngestModule {
  static forRoot(options: InngestModuleOptions): DynamicModule {
    return {
      module: InngestModule,
      global: true,
      providers: [{ provide: INNGEST_OPTIONS, useValue: options }, ...providers],
      exports,
    };
  }

  static forRootAsync(options: {
    imports?: ModuleImport[];
    inject?: Token[];
    useFactory: (...deps: never[]) => Awaitable<InngestModuleOptions>;
  }): DynamicModule {
    return {
      module: InngestModule,
      global: true,
      imports: options.imports ?? [],
      providers: [
        { provide: INNGEST_OPTIONS, useFactory: options.useFactory, inject: options.inject ?? [] },
        ...providers,
      ],
      exports,
    };
  }
}
