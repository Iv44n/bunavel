import type { ClientOptions } from '../interfaces/client-options.interface';
import type { MicroserviceOptions } from '../interfaces/microservice-options.interface';
import type { ClientTransport, ServerTransport } from '../interfaces/transport.interface';
import { Transport } from '../microservices.constants';
import { NatsClientTransport } from './nats/nats-client';
import { NatsServerTransport } from './nats/nats-server';
import type { ServerLogger } from '../server/microservice-server';
import { InProcessClientTransport } from './in-process/in-process-client';
import { InProcessServerTransport } from './in-process/in-process-server';
import type { Resolve } from './redis/redis-connection';
import { RedisClientTransport } from './redis/redis-client';
import { RedisServerTransport } from './redis/redis-server';
import { RedisStreamsClientTransport } from './redis/streams/streams-client';
import { RedisStreamsServerTransport } from './redis/streams/streams-server';
import { RmqClientTransport } from './rmq/rmq-client';
import { RmqServerTransport } from './rmq/rmq-server';
import { KafkaClientTransport } from './kafka/kafka-client';
import { KafkaServerTransport } from './kafka/kafka-server';
import { MqttClientTransport } from './mqtt/mqtt-client';
import { MqttServerTransport } from './mqtt/mqtt-server';
import { GrpcClientTransport } from './grpc/grpc-client';
import { GrpcServerTransport } from './grpc/grpc-server';
import { TcpClientTransport } from './tcp/tcp-client';
import { TcpServerTransport } from './tcp/tcp-server';
import { wireOf } from '../wire/resolve-wire';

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
    case Transport.REDIS:
      if (options.options?.streams)
        return new RedisStreamsServerTransport(options.options, logger, resolve, options);
      return new RedisServerTransport(options.options ?? {}, logger, resolve, options);
    case Transport.IN_PROCESS:
      return new InProcessServerTransport(options.options, logger);
    case Transport.NATS:
      return new NatsServerTransport(options.options ?? {}, logger, options);
    case Transport.RMQ:
      return new RmqServerTransport(options.options ?? {}, logger, options);
    case Transport.KAFKA:
      return new KafkaServerTransport(options.options ?? {}, logger, options);
    case Transport.MQTT:
      return new MqttServerTransport(options.options ?? {}, logger, options);
    case Transport.GRPC:
      return new GrpcServerTransport(options.options, logger);
    default:
      throw new Error(
        `Unknown microservice transport: ${String((options as { transport?: unknown }).transport)}`,
      );
  }
}

export function createClientTransport(options: ClientOptions, resolve?: Resolve): ClientTransport {
  wireOf(options, 'client');
  if ('customClass' in options) return options.customClass();
  switch (options.transport) {
    case Transport.TCP:
      return new TcpClientTransport(options.options, options);
    case Transport.REDIS:
      if (options.options?.streams)
        return new RedisStreamsClientTransport(options.options, resolve, options);
      return new RedisClientTransport(options.options, resolve, options);
    case Transport.IN_PROCESS:
      return new InProcessClientTransport(options.options);
    case Transport.NATS:
      return new NatsClientTransport(options.options, options);
    case Transport.RMQ:
      return new RmqClientTransport(options.options, options);
    case Transport.KAFKA:
      return new KafkaClientTransport(options.options, options);
    case Transport.MQTT:
      return new MqttClientTransport(options.options, options);
    case Transport.GRPC:
      return new GrpcClientTransport(options.options, options.timeout);
    default:
      throw new Error(
        `Unknown client transport: ${String((options as { transport?: unknown }).transport)}`,
      );
  }
}
