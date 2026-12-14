import {
  Transport,
  type NatsClientOptions,
  type NatsMicroserviceOptions,
} from 'bunavel/microservices';
// Registers Transport.NATS. Both the service and the HTTP app's client import this file.
import 'bunavel/microservices/nats';

/** Read when called, so a test can point both sides at its own NATS server. */
function servers() {
  return [process.env.NATS_URL ?? 'nats://localhost:4222'];
}

export function catsServerOptions(): NatsMicroserviceOptions {
  return {
    transport: Transport.NATS,
    // Every instance of the service joins this queue group: each message goes to one of them.
    options: { servers: servers(), queue: 'sample-17-cats' },
  };
}

export function catsClientOptions(): NatsClientOptions {
  return {
    transport: Transport.NATS,
    // confirm: emit() resolves once the NATS server has the event, not just the socket.
    options: { servers: servers(), confirm: true },
    timeout: 5_000,
  };
}
