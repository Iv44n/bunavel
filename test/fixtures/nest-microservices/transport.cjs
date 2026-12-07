// Nest transport options for the interop fixtures: <tcp|redis|nats> <port|url>.
const { Transport } = require('@nestjs/microservices');

module.exports = function transportOptions(kind, target) {
  if (kind === 'tcp')
    return { transport: Transport.TCP, options: { host: '127.0.0.1', port: Number(target) } };
  if (kind === 'nats') return { transport: Transport.NATS, options: { servers: target } };
  return {
    transport: Transport.REDIS,
    options: { host: new URL(target).hostname, port: Number(new URL(target).port) },
  };
};
