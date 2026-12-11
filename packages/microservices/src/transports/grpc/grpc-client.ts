import type { Instrumentation } from '@bunavel/core/internal';
import { ClientProxy } from '../../client/client-proxy';
import type { ReplyStream } from '../../client/reply-stream';
import { RpcConnectionError } from '../../exceptions/client.errors';
import type { GrpcTransportOptions } from '../../interfaces/grpc-options.interface';
import type { ClientTransport, OutgoingEvent } from '../../interfaces/transport.interface';
import { DEFAULT_CONNECT_TIMEOUT, GRPC_DEFAULT_URL } from '../../microservices.constants';
import {
  clientClosed,
  clientMethod,
  type GrpcCallOptions,
  type MethodHost,
} from './grpc-client-methods';
import {
  channelOptions,
  collectServices,
  loadGrpc,
  loadPackages,
  type GrpcMetadata,
  type GrpcServiceClient,
  type GrpcServiceClientConstructor,
} from './grpc-package';

/** grpc-js' connectivity state READY. */
const READY = 2;

const channelReady = (client: GrpcServiceClient): boolean =>
  (client as unknown as { getChannel(): { getConnectivityState(connect: boolean): number } })
    .getChannel()
    .getConnectivityState(false) === READY;

const UNSUPPORTED =
  'gRPC: send() and emit() are not supported; call the methods of getService(name) instead';

/**
 * What `getService()` returns for a service: each method of the proto, by its name and its
 * camelCase name. Type it with an interface of your own:
 *
 *   interface HeroService {
 *     findOne(req: { id: number }, metadata?: Metadata): ReplyStream<Hero>;
 *     list(req: Empty): ReplyStream<Hero>;
 *   }
 */
export type GrpcServiceMethods = Record<
  string,
  (input?: unknown, metadata?: GrpcMetadata, options?: GrpcCallOptions) => ReplyStream<unknown>
>;

/**
 * The gRPC transport's client side: one grpc-js client per service, made on its first
 * `getService()`, all to `url`. grpc-js connects on the first call and reconnects by itself.
 */
export class GrpcClientTransport implements ClientTransport {
  private services: Map<string, GrpcServiceClientConstructor> | undefined;
  private readonly clients = new Map<string, GrpcServiceClient>();
  /** The channel connect() opened: it tells `connected`. */
  private probe: GrpcServiceClient | undefined;
  private closed = false;
  /** Rejects the connect() in progress. */
  private giveUp: ((error: Error) => void) | undefined;
  /** ms each call may take (its deadline), unless it passes one; undefined: none. */
  private readonly deadline: number | undefined;

  constructor(
    private readonly options: GrpcTransportOptions,
    /** The client's `timeout`: each call's deadline. 0, Infinity or none: no deadline. */
    timeout?: number,
  ) {
    this.deadline =
      timeout !== undefined && Number.isFinite(timeout) && timeout > 0 ? timeout : undefined;
  }

  /** Whether a channel to `url` is ready now (grpc-js reconnects by itself). */
  get connected(): boolean {
    if (this.closed) return false;

    return [this.probe, ...this.clients.values()].some(
      (client) => client !== undefined && channelReady(client),
    );
  }

  /**
   * Waits until a channel to `url` is ready: rejects with RpcConnectionError if it isn't
   * within the client's `timeout` (10 s without one). Opens the client again after close().
   */
  async connect(): Promise<void> {
    this.closed = false;

    if (this.probe && channelReady(this.probe)) return;

    const grpc = loadGrpc() as unknown as {
      Client: new (url: string, credentials: unknown, options?: object) => GrpcServiceClient;
    };

    this.probe?.close();
    const probe = (this.probe = new grpc.Client(
      this.url,
      this.credentials(),
      channelOptions(this.options),
    ));
    const wait = this.deadline ?? DEFAULT_CONNECT_TIMEOUT;

    try {
      await new Promise<void>((resolve, reject) => {
        // close() gives the wait up: grpc-js doesn't call back for a closed channel.
        this.giveUp = reject;
        probe.waitForReady(Date.now() + wait, (error) => (error ? reject(error) : resolve()));
      });
    } catch (error) {
      if (this.probe === probe) this.probe = undefined;

      probe.close();
      throw new RpcConnectionError(
        `Could not connect to gRPC at ${this.url}: ${(error as Error).message}`,
        { cause: error },
      );
    } finally {
      this.giveUp = undefined;
    }
  }

  send(): void {
    throw new Error(UNSUPPORTED);
  }

  cancel(): void {}

  async emit(_packet: OutgoingEvent): Promise<void> {
    throw new Error(UNSUPPORTED);
  }

  /** Closes every channel; calls made after it reject with RpcConnectionError (until connect()). */
  async close(): Promise<void> {
    this.closed = true;

    for (const client of this.clients.values()) client.close();

    this.clients.clear();
    this.probe?.close();
    this.probe = undefined;
    this.giveUp?.(new Error('Client closed'));
  }

  /** The service's methods (by its name below a package, or its full name). */
  getService<T extends object = GrpcServiceMethods>(
    name: string,
    /** The app's observability hooks, looked up per call: calls are traced, context sent. */
    instrumentation?: () => Instrumentation | undefined,
  ): T {
    const ctor = this.lookup(name);
    const host: MethodHost = {
      client: () => {
        if (this.closed) throw clientClosed();

        return this.getClientByServiceName(name);
      },
      deadline: this.deadline,
      service: name,
      instrumentation,
      metadata: () => new (loadGrpc().Metadata)(),
    };
    const methods: Record<string, unknown> = {};

    for (const [key, method] of Object.entries(ctor.service)) {
      const fn = clientMethod(host, key, method);

      methods[key] = fn;

      // grpc-js' camelCase name (`findOne` for `FindOne`).
      if (method.originalName) methods[method.originalName] = fn;
    }

    return methods as T;
  }

  /** grpc-js' own client of the service (made once, closed by close()). */
  getClientByServiceName<T = GrpcServiceClient>(name: string): T {
    let client = this.clients.get(name);

    if (!client) {
      const Ctor = this.lookup(name);

      client = new Ctor(this.url, this.credentials(), channelOptions(this.options));
      this.clients.set(name, client);
    }

    return client as T;
  }

  private get url(): string {
    return this.options.url ?? GRPC_DEFAULT_URL;
  }

  private credentials(): unknown {
    return this.options.credentials ?? loadGrpc().credentials.createInsecure();
  }

  private lookup(name: string): GrpcServiceClientConstructor {
    if (!this.services) {
      const services = new Map<string, GrpcServiceClientConstructor>();

      for (const [pkgName, pkg] of loadPackages(loadGrpc(), this.options).packages)
        for (const [service, ctor] of collectServices(pkg)) {
          if (!services.has(service)) services.set(service, ctor);

          services.set(pkgName ? `${pkgName}.${service}` : service, ctor);
        }

      this.services = services;
    }

    const ctor = this.services.get(name);

    if (!ctor)
      throw new Error(
        `gRPC: no service "${name}" in ${[this.options.package].flat().join(', ')} (it has ${[...this.services.keys()].join(', ')})`,
      );

    return ctor;
  }
}

/**
 * A gRPC client: `getService(name)` gives the service's methods, each returning a
 * ReplyStream (await a unary or client-streaming call, iterate a streaming one). `send()`
 * and `emit()` aren't supported.
 *
 *   const heroes = client.getService<HeroService>('HeroService');
 *   const hero = await heroes.findOne({ id: 1 });
 *   for await (const h of heroes.list({})) render(h);
 */
export class ClientGrpc extends ClientProxy {
  constructor(
    private readonly grpcTransport: GrpcClientTransport,
    options: { timeout?: number } = {},
  ) {
    super(grpcTransport, options);
  }

  getService<T extends object = GrpcServiceMethods>(name: string): T {
    return this.grpcTransport.getService<T>(name, this.instrumentation);
  }

  getClientByServiceName<T = GrpcServiceClient>(name: string): T {
    return this.grpcTransport.getClientByServiceName<T>(name);
  }
}
