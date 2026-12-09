// The Kafka transport. Importing this module registers it for `Transport.KAFKA`; it uses the
// optional peer @platformatic/kafka.
import { Transport } from './microservices.constants';
import { KafkaClientTransport } from './transports/kafka/kafka-client';
import { KafkaServerTransport } from './transports/kafka/kafka-server';
import { registerTransport } from './transports/transport-registry';

registerTransport(Transport.KAFKA, {
  server: (options, logger) => new KafkaServerTransport(options.options ?? {}, logger, options),
  client: (options) => new KafkaClientTransport(options.options, options),
});

export { KafkaServerTransport, KafkaClientTransport };
