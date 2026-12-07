// Nest transport options for the interop fixtures: <tcp|redis|nats|rmq> <port|url> [queue].
const { Transport } = require('@nestjs/microservices');

module.exports = function transportOptions(kind, target, queue) {
  if (kind === 'tcp')
    return { transport: Transport.TCP, options: { host: '127.0.0.1', port: Number(target) } };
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
