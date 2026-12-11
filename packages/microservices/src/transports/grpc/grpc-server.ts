import {
  GrpcMethodStreamingType,
  grpcPatternOf,
  grpcRoute,
} from '../../decorators/grpc.decorators';
import type { GrpcTransportOptions } from '../../interfaces/grpc-options.interface';
import type { MessageDispatcher, ServerTransport } from '../../interfaces/transport.interface';
import { CLOSE_FLUSH_TIMEOUT, GRPC_DEFAULT_URL } from '../../microservices.constants';
import type { ServerLogger } from '../../server/microservice-server';
import { implementMethod, type CallEnv } from './grpc-calls';
import {
  channelOptions,
  collectServices,
  loadGrpc,
  loadPackages,
  type GrpcMethodDefinition,
  type GrpcServer,
} from './grpc-package';

/**
 * The gRPC transport's server, on grpc-js (which runs on Bun's `node:http2`): loads the
 * proto packages, and serves each method of their services that has a handler
 * (`@GrpcMethod`, `@GrpcStreamMethod`, `@GrpcStreamCall`). A method without one answers
 * UNIMPLEMENTED (grpc-js does). Handlers go through the same pipeline as other transports:
 * guards, interceptors, filters, and draining on close.
 */
export class GrpcServerTransport implements ServerTransport {
  readonly name = 'GRPC';
  private server: GrpcServer | undefined;
  private bound: number | undefined;
  /** Settles once every call ended, after stopAccepting(). */
  private shutdown: Promise<void> | undefined;
  private seq = 0;

  constructor(
    private readonly options: GrpcTransportOptions,
    private readonly logger: ServerLogger,
  ) {}

  /** The port bound (useful with port 0), once listening. */
  get port(): number | undefined {
    return this.bound;
  }

  /** grpc-js' Server, once listening. */
  unwrap(): GrpcServer {
    if (!this.server) throw new Error('gRPC: not listening yet (call listen() first)');

    return this.server;
  }

  async listen(dispatcher: MessageDispatcher, routes: readonly string[]): Promise<void> {
    const grpc = loadGrpc();
    const { definition, packages } = loadPackages(grpc, this.options);
    const server = (this.server = new grpc.Server(channelOptions(this.options)));

    this.options.onLoadPackageDefinition?.(definition, server);
    const env: CallEnv = { grpc, dispatcher, nextId: () => String(++this.seq) };
    const known = new Set(routes);
    const served = new Set<string>();

    for (const [, pkg] of packages)
      for (const [name, ctor] of collectServices(pkg)) {
        const implementation: Record<string, unknown> = {};

        for (const [key, method] of Object.entries(ctor.service)) {
          const found = this.routeOf(known, name, method, key);

          if (!found) continue;

          implementation[key] = implementMethod(env, method, found.route, found.streaming);
          served.add(found.route);
        }

        server.addService(ctor.service, implementation);
      }

    // A gRPC handler no method of the protos has: its service or method name is wrong.
    for (const route of routes) {
      const pattern = grpcPatternOf(route);

      if (pattern && !served.has(route))
        this.logger.warn(
          `gRPC: no method of the proto packages matches the handler of ${pattern.service}.${pattern.rpc} (${pattern.streaming}); check its service and method names`,
        );
    }

    const url = this.options.url ?? GRPC_DEFAULT_URL;
    const credentials = this.options.credentials ?? grpc.ServerCredentials.createInsecure();

    try {
      this.bound = await new Promise<number>((resolve, reject) =>
        server.bindAsync(url, credentials, (error, port) =>
          error ? reject(error) : resolve(port),
        ),
      );
    } catch (error) {
      this.server = undefined;
      server.forceShutdown();
      throw new Error(`gRPC: could not bind ${url}: ${(error as Error).message}`, { cause: error });
    }
  }

  /**
   * Refuse new calls (grpc-js answers them UNAVAILABLE and sends GOAWAY); calls in flight go
   * on until they end or close() cuts them.
   */
  async stopAccepting(): Promise<void> {
    const server = this.server;

    if (!server || this.shutdown) return;

    this.shutdown = new Promise<void>((resolve) => server.tryShutdown(() => resolve()));
  }

  /**
   * Waits a moment (up to a second) for what calls in flight already answered to go out, then
   * cancels the calls still open.
   */
  async close(): Promise<void> {
    const server = this.server;

    if (!server) return;

    await this.stopAccepting();
    this.server = undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;

    await Promise.race([
      this.shutdown,
      new Promise<void>((resolve) => (timer = setTimeout(resolve, CLOSE_FLUSH_TIMEOUT))),
    ]);
    clearTimeout(timer);
    this.shutdown = undefined;
    server.forceShutdown();
  }

  /**
   * The handler of a method: by the service's name below its package, then by its full name
   * (`hero.HeroService`). A request-streaming method takes a `GrpcStreamMethod` handler
   * first, then a `GrpcStreamCall` one.
   */
  private routeOf(
    known: Set<string>,
    service: string,
    method: GrpcMethodDefinition,
    key: string,
  ): { route: string; streaming: GrpcMethodStreamingType } | undefined {
    const full = method.path.split('/')[1];
    const kinds = method.requestStream
      ? [GrpcMethodStreamingType.RX_STREAMING, GrpcMethodStreamingType.PT_STREAMING]
      : [GrpcMethodStreamingType.NO_STREAMING];

    for (const streaming of kinds)
      for (const name of [service, full])
        for (const r of new Set([key, method.originalName ?? key])) {
          if (name === undefined) continue;

          const route = grpcRoute(name, r, streaming);

          if (known.has(route)) return { route, streaming };
        }

    return undefined;
  }
}
