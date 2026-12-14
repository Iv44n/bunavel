import {
  Transport,
  type RmqClientOptions,
  type RmqMicroserviceOptions,
} from 'bunavel/microservices';
// Registers Transport.RMQ. Both the service and the HTTP app's client import this file.
import 'bunavel/microservices/rmq';

/** The queue the service consumes and the client publishes to. */
export const CATS_QUEUE = 'sample-20-cats';

/** ms the HTTP app waits for a reply; requests expire in the queue after as long. */
export const REQUEST_TIMEOUT = 5_000;

/** Read when called, so a test can point both sides at its own broker. */
function urls() {
  return [process.env.RMQ_URL ?? 'amqp://localhost:5672'];
}

export function catsServerOptions(): RmqMicroserviceOptions {
  return {
    transport: Transport.RMQ,
    options: {
      urls: urls(),
      queue: CATS_QUEUE,
      queueOptions: { durable: true },
      // Handlers acknowledge each message themselves (ctx.ack()); until then it stays queued.
      noAck: false,
      prefetchCount: 10,
    },
  };
}

export function catsClientOptions(): RmqClientOptions {
  return {
    transport: Transport.RMQ,
    options: { urls: urls(), queue: CATS_QUEUE, queueOptions: { durable: true }, persistent: true },
    timeout: REQUEST_TIMEOUT,
  };
}
