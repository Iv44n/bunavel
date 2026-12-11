import type { ModuleRef } from '@bunavel/core';
import { frameworkLogger, type Container } from '@bunavel/core/internal';
import type { AnyExceptionFilter, AnyGuard, AnyInterceptor } from '@bunavel/http';
import type { RpcContext } from '../context/rpc.context';
import type { MicroserviceOptions } from '../interfaces/microservice-options.interface';
import type { PreRequestHook } from '../interfaces/pre-request-hook.interface';
import { resolvePreRequestHooks } from '../pipeline/pre-request-hooks';
import type { ServerTransport } from '../interfaces/transport.interface';
import { DEFAULT_DRAIN_TIMEOUT, Transport } from '../microservices.constants';
import { type GlobalEnhancers, MicroservicesExplorer } from '../microservices.explorer';
import { MicroserviceServer, type ServerLogger } from '../server/microservice-server';
import { createServerTransport } from '../transports/create-transport';
import { InProcessServerTransport } from '../transports/in-process/in-process-server';
import { TcpServerTransport } from '../transports/tcp/tcp-server';

type Enhancer<T> = (new (...args: never[]) => T) | T;

const consoleLogger: ServerLogger = {
  error: (message, error) => console.error(`[bunavel:microservices] ${message}`, error ?? ''),
  warn: (message) => console.warn(`[bunavel:microservices] ${message}`),
};

/**
 * One microservice server of an app: its transport, global enhancers and handlers. Returned
 * by `app.connectMicroservice()`, and started by `app.startAllMicroservices()` (not by
 * `app.listen()`).
 */
export class Microservice {
  readonly transport: ServerTransport;
  private readonly globals: { guards: unknown[]; interceptors: unknown[]; filters: unknown[] } = {
    guards: [],
    interceptors: [],
    filters: [],
  };
  private readonly hooks: PreRequestHook[] = [];
  private server: MicroserviceServer | undefined;
  private starting: Promise<void> | undefined;
  /**
   * Where the server and its transport log: the app's LoggerModule when it has one (and this
   * isn't assigned), else the console.
   */
  logger: ServerLogger = frameworkLogger(
    () => this.container.instrumentation,
    'bunavel:microservices',
    consoleLogger,
  );
  /** Called with errors handlers throw that become 'Internal server error' (logged by default). */
  onUnhandledError: (error: unknown, ctx: RpcContext) => void = (error, ctx) => {
    this.logger.error(`Unhandled error in ${ctx.route.method} ${ctx.pattern}:`, error);
  };

  /**
   * What the server and its transport log through: `logger` as it is now, and a logger that
   * throws can't break a reply or a connection (what it failed to log is lost, nothing else).
   */
  private readonly safeLogger: ServerLogger = {
    error: (message, error) => {
      try {
        this.logger.error(message, error);
      } catch {}
    },
    warn: (message) => {
      try {
        this.logger.warn(message);
      } catch {}
    },
    debug: (message) => {
      try {
        this.logger.debug?.(message);
      } catch {}
    },
  };

  /** @internal Built by createMicroservice() and connectMicroservice(). */
  constructor(
    private readonly container: Container,
    private readonly root: ModuleRef,
    private readonly options: MicroserviceOptions,
    /** The HTTP app's global enhancers, applied first (`inheritAppConfig`). */
    private readonly inherited?: GlobalEnhancers,
    /** Connected to an HTTP app (`connectMicroservice()`), not standalone. */
    private readonly hybrid = false,
  ) {
    this.transport = createServerTransport(options, this.safeLogger, (token) =>
      root.get(token, { optional: true }),
    );
  }

  useGlobalGuards(...guards: Enhancer<AnyGuard>[]): this {
    this.assertNotStarted('useGlobalGuards');
    this.globals.guards.push(...guards);

    return this;
  }

  useGlobalInterceptors(...interceptors: Enhancer<AnyInterceptor>[]): this {
    this.assertNotStarted('useGlobalInterceptors');
    this.globals.interceptors.push(...interceptors);

    return this;
  }

  useGlobalFilters(...filters: Enhancer<AnyExceptionFilter>[]): this {
    this.assertNotStarted('useGlobalFilters');
    this.globals.filters.push(...filters);

    return this;
  }

  /**
   * Run `hooks` before guards on every message and event, in order (after the
   * `preRequestHooks` option's): to set call context (an AsyncLocalStorage around `next()`),
   * measure, or answer early. See PreRequestHook.
   */
  registerPreRequestHook(...hooks: PreRequestHook[]): this {
    this.assertNotStarted('registerPreRequestHook');
    this.hooks.push(...hooks);

    return this;
  }

  /** The TCP port bound (with `port: 0`, the one picked); undefined for other transports. */
  get port(): number | undefined {
    const transport = this.transport;

    if (transport instanceof TcpServerTransport) return transport.port;

    // The gRPC server comes from its own entry (`@bunavel/microservices/grpc`), never imported here.
    if (transport.name === Transport.GRPC) {
      const port: unknown = Reflect.get(transport, 'port');

      return typeof port === 'number' ? port : undefined;
    }

    return undefined;
  }

  get listening(): boolean {
    return this.server?.listening ?? false;
  }

  /** Handlers (and their replies) still running. */
  get inFlight(): number {
    return this.server?.inFlight ?? 0;
  }

  /**
   * @internal Compile the handlers and start receiving. The app must be initialized: the
   * enhancers built here then get onModuleInit/onApplicationBootstrap, as route enhancers do.
   */
  start(): Promise<void> {
    return (this.starting ??= this.run().catch((error: unknown) => {
      this.starting = undefined;
      throw error;
    }));
  }

  private async run(): Promise<void> {
    const inherited = this.inherited;
    const globals: GlobalEnhancers = {
      guards: [...(inherited?.guards ?? []), ...this.globals.guards],
      interceptors: [...(inherited?.interceptors ?? []), ...this.globals.interceptors],
      filters: [...this.globals.filters, ...(inherited?.filters ?? [])],
      cancelOnDisconnect: this.options.cancelOnDisconnect,
      preRequestHooks: resolvePreRequestHooks(this.root, [
        ...(this.options.preRequestHooks ?? []),
        ...this.hooks,
      ]),
    };
    const explorer = new MicroservicesExplorer(
      this.root,
      (e, ctx) => this.onUnhandledError(e, ctx),
      (message) => this.safeLogger.warn(message),
    );
    const registry = explorer.explore(this.transport.name, globals);

    await this.container.runHook('onModuleInit');
    await this.container.runHook('onApplicationBootstrap');
    const server = new MicroserviceServer(
      this.transport,
      registry,
      this.safeLogger,
      this.options.drainTimeout ?? DEFAULT_DRAIN_TIMEOUT,
      // The app's HTTP handlers may call an in-process server: it stays up until HTTP stopped.
      this.hybrid && this.transport instanceof InProcessServerTransport,
      this.options.streamCreditTimeout,
      this.container.instrumentation,
    );

    // Set before listen(): close() during a slow start (a broker not up yet) stops it.
    this.server = server;

    try {
      await server.listen();
    } catch (error) {
      this.server = undefined;
      throw error;
    }

    // Drains in beforeApplicationShutdown and closes in onApplicationShutdown, ahead of the
    // providers it uses (tracked last, so first in shutdown's reverse order).
    this.container.track(server);
  }

  /** Drain in-flight handlers, then close the transport. app.close() does this. */
  async close(): Promise<void> {
    const closing = this.server?.close();

    await this.starting?.catch(() => {});
    await (closing ?? this.server?.close());
  }

  private assertNotStarted(method: string): void {
    if (this.starting) throw new Error(`${method}() must be called before the microservice starts`);
  }
}
