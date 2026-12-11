// Reference transport options for the interop fixtures: <tcp|redis|nats|rmq|kafka|mqtt> <port|url|brokers> [queue|namespace].
const { Transport } = require('@nestjs/microservices');

module.exports = function transportOptions(kind, target, queue) {
  if (kind === 'tcp')
    return { transport: Transport.TCP, options: { host: '127.0.0.1', port: Number(target) } };

  // Kafka: a group per namespace, reading from the start (topics are fresh per run).
  if (kind === 'kafka')
    return {
      transport: Transport.KAFKA,
      options: {
        client: { brokers: target.split(','), clientId: queue },
        consumer: { groupId: `${queue}-nest`, sessionTimeout: 6000, heartbeatInterval: 500 },
        subscribe: { fromBeginning: true },
      },
    };

  // MQTT 5, for user properties.
  if (kind === 'mqtt')
    return { transport: Transport.MQTT, options: { url: target, protocolVersion: 5 } };

  if (kind === 'nats') return { transport: Transport.NATS, options: { servers: target } };

  // RabbitMQ 4 refuses transient non-exclusive queues: durable, removed once unused.
  if (kind === 'rmq')
    return {
      transport: Transport.RMQ,
      options: { urls: [target], queue, queueOptions: { durable: true, autoDelete: true } },
    };

  return {
    transport: Transport.REDIS,
    options: { host: new URL(target).hostname, port: Number(new URL(target).port) },
  };
};
