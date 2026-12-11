import type { ClientProxy } from '../client/client-proxy';
import type { ClientOptions } from '../interfaces/client-options.interface';
import type { MicroserviceOptions } from '../interfaces/microservice-options.interface';
import type { ClientTransport, ServerTransport } from '../interfaces/transport.interface';
import { Transport } from '../microservices.constants';
import type { ServerLogger } from '../server/microservice-server';
import type { Resolve } from './redis/redis-connection';

type ServerOptionsOf<K extends Transport> = Extract<MicroserviceOptions, { transport: K }>;
type ClientOptionsOf<K extends Transport> = Extract<ClientOptions, { transport: K }>;

/** How a transport that lives in its own entry module builds its server and client. */
export interface TransportFactory<K extends Transport = Transport> {
  server(options: ServerOptionsOf<K>, logger: ServerLogger, resolve: Resolve): ServerTransport;
  client(options: ClientOptionsOf<K>, resolve?: Resolve): ClientTransport;
}

/** Wraps a client transport in what `createClient()` returns for it (gRPC: a ClientGrpc). */
export type ProxyFactory = (
  transport: ClientTransport,
  options: ClientOptions,
) => ClientProxy | undefined;

/**
 * The transports beyond TCP and in-process. Each one registers itself when its entry module is
 * imported (`@bunavel/microservices/kafka`...), so the main entry never references them and a
 * bundle or executable carries only the transports, and the optional peers, an app imports.
 */
const factories = new Map<Transport, TransportFactory>();
const proxies: ProxyFactory[] = [];

/** @internal Called by each transport's entry module. */
export function registerTransport<K extends Transport>(
  transport: K,
  factory: TransportFactory<K>,
): void {
  factories.set(transport, factory as unknown as TransportFactory);
}

/** @internal Called by an entry module whose clients `createClient()` wraps differently. */
export function registerClientProxy(proxy: ProxyFactory): void {
  proxies.push(proxy);
}

/** @internal The proxy a registered transport wants for this client transport, if any. */
export function proxyFor(
  transport: ClientTransport,
  options: ClientOptions,
): ClientProxy | undefined {
  for (const proxy of proxies) {
    const made = proxy(transport, options);

    if (made) return made;
  }

  return undefined;
}

/** The entry module that registers each transport, by `Transport` value. */
export const TRANSPORT_ENTRIES: Partial<Record<Transport, string>> = {
  [Transport.REDIS]: 'redis',
  [Transport.NATS]: 'nats',
  [Transport.RMQ]: 'rmq',
  [Transport.KAFKA]: 'kafka',
  [Transport.MQTT]: 'mqtt',
  [Transport.GRPC]: 'grpc',
};

/** The entry to import for `transport`, if it is one of those (own keys only: not 'constructor'). */
export function entryOf(transport: unknown): string | undefined {
  return typeof transport === 'string' && Object.hasOwn(TRANSPORT_ENTRIES, transport)
    ? TRANSPORT_ENTRIES[transport as Transport]
    : undefined;
}

/**
 * Why `transport` can't be built here, or undefined when it can: TCP, in-process, and the
 * transports whose entry was imported. Read by packages that can't import this one (health)
 * through `globalThis[Symbol.for('bunavel.microservices.transportProblem')]`.
 */
export function transportProblem(
  transport: unknown,
  side: 'microservice' | 'client',
): string | undefined {
  if (transport === Transport.TCP || transport === Transport.IN_PROCESS) return undefined;

  if (factories.has(transport as Transport)) return undefined;

  const entry = entryOf(transport);

  if (entry === undefined) {
    const what = side === 'client' ? 'client transport' : 'microservice transport';

    return `Unknown ${what}: ${String(transport)}`;
  }

  return (
    `The ${String(transport)} transport isn't loaded. Import its entry once, before creating the ` +
    `${side}: import '@bunavel/microservices/${entry}' (or 'bunavel/microservices/${entry}'). ` +
    'Each transport has its own entry so an app bundles only the transports it uses.'
  );
}

(globalThis as Record<symbol, unknown>)[Symbol.for('bunavel.microservices.transportProblem')] =
  transportProblem;

/** @internal The registered factory, or an error saying which entry to import. */
export function transportFactory(
  transport: unknown,
  side: 'microservice' | 'client',
): TransportFactory {
  const factory = factories.get(transport as Transport);

  if (factory) return factory;

  throw new Error(transportProblem(transport, side));
}
