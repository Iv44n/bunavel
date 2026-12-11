import type { ClientOptions } from '../interfaces/client-options.interface';
import type { MicroserviceOptions } from '../interfaces/microservice-options.interface';
import type { ClientTransport, ServerTransport } from '../interfaces/transport.interface';
import { Transport } from '../microservices.constants';
import type { ServerLogger } from '../server/microservice-server';
import { InProcessClientTransport } from './in-process/in-process-client';
import { InProcessServerTransport } from './in-process/in-process-server';
import type { Resolve } from './redis/redis-connection';
import { TcpClientTransport } from './tcp/tcp-client';
import { TcpServerTransport } from './tcp/tcp-server';
import { transportFactory } from './transport-registry';
import { wireOf } from '../wire/resolve-wire';

/**
 * TCP and in-process are built in. Every other transport comes from its entry module
 * (`@bunavel/microservices/kafka`...), which registers it when imported.
 */
export function createServerTransport(
  options: MicroserviceOptions,
  logger: ServerLogger,
  resolve: Resolve,
): ServerTransport {
  // Refuses a wire or codec this transport can't use, before it is built.
  wireOf(options, 'server');

  if ('strategy' in options) {
    const strategy = options.strategy;

    if (!strategy || typeof strategy.listen !== 'function')
      throw new Error(
        'Microservice strategy must implement ServerTransport (listen, stopAccepting, close)',
      );

    return strategy;
  }

  switch (options.transport) {
    case Transport.TCP:
      return new TcpServerTransport(options.options ?? {}, logger, options);
    case Transport.IN_PROCESS:
      return new InProcessServerTransport(options.options, logger);
    default:
      return transportFactory(options.transport, 'microservice').server(options, logger, resolve);
  }
}

export function createClientTransport(options: ClientOptions, resolve?: Resolve): ClientTransport {
  wireOf(options, 'client');

  if ('customClass' in options) return options.customClass();

  switch (options.transport) {
    case Transport.TCP:
      return new TcpClientTransport(options.options, options);
    case Transport.IN_PROCESS:
      return new InProcessClientTransport(options.options);
    default:
      return transportFactory(options.transport, 'client').client(options, resolve);
  }
}
