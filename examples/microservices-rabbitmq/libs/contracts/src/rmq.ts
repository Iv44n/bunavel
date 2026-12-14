import {
  Transport,
  type RmqClientOptions,
  type RmqMicroserviceOptions,
  type RmqQueueOptions,
} from 'bunavel/microservices';
// Registers Transport.RMQ for both apps.
import 'bunavel/microservices/rmq';
import { positiveInt } from './env';

/**
 * Queue names and connection settings, read when called (not at import), so a test can point
 * both apps at its own broker and its own queues.
 */
export function rmqConfig(env: Record<string, string | undefined> = process.env) {
  const prefix = env.RMQ_QUEUE_PREFIX ?? '';

  return {
    urls: [env.RMQ_URL ?? 'amqp://localhost:5672'],
    /** Quote requests. Unanswered ones expire; nothing here is worth keeping. */
    quotesQueue: `${prefix}fulfillment.quotes`,
    /** Orders to ship. Ones the worker gives up on move to the dead-letter queue. */
    ordersQueue: `${prefix}fulfillment.orders`,
    deadLetterQueue: `${prefix}fulfillment.dead`,
    /** Status events back to the orders API. */
    ordersEventsQueue: `${prefix}orders.events`,
    /** ms the orders API waits for a quote; the request expires in the queue after as long. */
    requestTimeout: positiveInt('FULFILLMENT_TIMEOUT_MS', env.FULFILLMENT_TIMEOUT_MS, 5000),
  };
}

/**
 * The orders queue's arguments. Every side that declares a queue must pass the same ones, or
 * the broker refuses the second declaration. A message a handler rejects goes through the
 * default exchange (`''`) to the queue named by the routing key: the dead-letter queue.
 */
function ordersQueueOptions() {
  return {
    durable: true,
    deadLetterExchange: '',
    deadLetterRoutingKey: rmqConfig().deadLetterQueue,
  };
}

/** Options for a server consuming `queue`; it acknowledges each message itself. */
function server(queue: string, queueOptions: RmqQueueOptions): RmqMicroserviceOptions {
  return {
    transport: Transport.RMQ,
    options: { urls: rmqConfig().urls, queue, queueOptions, noAck: false, prefetchCount: 10 },
  };
}

/** Options for a client publishing to `queue`, with messages that survive a broker restart. */
function client(queue: string, queueOptions: RmqQueueOptions): RmqClientOptions {
  const { urls, requestTimeout } = rmqConfig();

  return {
    transport: Transport.RMQ,
    options: { urls, queue, queueOptions, persistent: true },
    timeout: requestTimeout,
  };
}

export const quotesServerOptions = () => server(rmqConfig().quotesQueue, { durable: true });
export const quotesClientOptions = () => client(rmqConfig().quotesQueue, { durable: true });

export const ordersServerOptions = () => server(rmqConfig().ordersQueue, ordersQueueOptions());
export const ordersClientOptions = () => client(rmqConfig().ordersQueue, ordersQueueOptions());

export const orderEventsServerOptions = () =>
  server(rmqConfig().ordersEventsQueue, { durable: true });
export const orderEventsClientOptions = () =>
  client(rmqConfig().ordersEventsQueue, { durable: true });
