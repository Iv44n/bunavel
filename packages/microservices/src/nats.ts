// The NATS transport. Importing this module registers it for `Transport.NATS`; it uses the
// optional peer @nats-io/transport-node.
import { Transport } from './microservices.constants';
import { NatsClientTransport } from './transports/nats/nats-client';
import { NatsServerTransport } from './transports/nats/nats-server';
import { registerTransport } from './transports/transport-registry';

registerTransport(Transport.NATS, {
  server: (options, logger) => new NatsServerTransport(options.options ?? {}, logger, options),
  client: (options) => new NatsClientTransport(options.options, options),
});

export { NatsServerTransport, NatsClientTransport };
