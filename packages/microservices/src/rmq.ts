// The RabbitMQ transport. Importing this module registers it for `Transport.RMQ`; it uses the
// optional peers amqplib and amqp-connection-manager.
import { Transport } from './microservices.constants';
import { RmqClientTransport } from './transports/rmq/rmq-client';
import { RmqServerTransport } from './transports/rmq/rmq-server';
import { registerTransport } from './transports/transport-registry';

registerTransport(Transport.RMQ, {
  server: (options, logger) => new RmqServerTransport(options.options ?? {}, logger, options),
  client: (options) => new RmqClientTransport(options.options, options),
});

export { RmqServerTransport, RmqClientTransport };
