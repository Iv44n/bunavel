import { connect, type Channel, type GetMessage } from 'amqplib';
import { Test, request, type TestingModule } from 'bunavel/testing';
import {
  orderEventsServerOptions,
  ordersServerOptions,
  quotesServerOptions,
  rmqConfig,
} from '@app/contracts';
import { FulfillmentModule } from '../apps/fulfillment/src/fulfillment/fulfillment.module';
import { AppModule } from '../apps/orders/src/app.module';
import type { Order } from '../apps/orders/src/orders/interfaces/order.interface';

export const RMQ_URL = process.env.TEST_RMQ_URL;

export const ADA = { authorization: 'Bearer test-token-ada-0123456789abcdef' };

/** Runs `fn` on a channel of a connection of its own. */
export async function withChannel<T>(fn: (channel: Channel) => Promise<T>): Promise<T> {
  const connection = await connect(RMQ_URL!);

  try {
    return await fn(await connection.createChannel());
  } finally {
    await connection.close();
  }
}

export const messageCount = (queue: string) =>
  withChannel(async (channel) => (await channel.checkQueue(queue)).messageCount);

/** The dead-letter queue's messages, each taken and put back. */
export const deadLetters = () =>
  withChannel(async (channel) => {
    const taken: GetMessage[] = [];
    let message = await channel.get(rmqConfig().deadLetterQueue);

    while (message) {
      taken.push(message);
      message = await channel.get(rmqConfig().deadLetterQueue);
    }

    // Put them back only now: a message put back at once would be taken again.
    for (const dead of taken) channel.nack(dead, false, true);

    return taken.map((m) => ({
      body: JSON.parse(m.content.toString()) as { pattern: string; data: unknown },
      reason: m.properties.headers?.['x-first-death-reason'] as string | undefined,
    }));
  });

/** Messages are asynchronous: poll until `done` holds. */
export async function eventually<T>(
  read: () => Promise<T>,
  done: (value: T) => boolean,
): Promise<T> {
  for (let i = 0; i < 150; i++) {
    const value = await read();

    if (done(value)) return value;

    await Bun.sleep(20);
  }

  throw new Error('timed out');
}

/**
 * Boots the orders API (and the worker, unless `worker: false`) on queues of their own, with a
 * prefix no other run shares, on a broker other tests use too. `stop()` closes both, deletes
 * the queues and puts the environment back.
 */
export async function startApps({ worker = true } = {}) {
  const env = {
    RMQ_URL,
    RMQ_QUEUE_PREFIX: `tut-rmq-${process.pid}-${crypto.randomUUID().slice(0, 8)}-`,
    FULFILLMENT_TIMEOUT_MS: '1000',
    RETRY_DELAY_MS: '50',
    API_TOKENS: 'test-token-ada-0123456789abcdef:ada',
  };
  const previous = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));

  Object.assign(process.env, env);

  const config = rmqConfig();
  const queues = [
    config.quotesQueue,
    config.ordersQueue,
    config.deadLetterQueue,
    config.ordersEventsQueue,
  ];
  let fulfillment: TestingModule | undefined;

  if (worker) {
    fulfillment = await Test.createTestingModule(FulfillmentModule).compile();
    fulfillment.connectMicroservice(quotesServerOptions());
    fulfillment.connectMicroservice(ordersServerOptions());
    await fulfillment.startAllMicroservices();
  }

  const orders = await Test.createTestingModule(AppModule).compile();

  orders.connectMicroservice(orderEventsServerOptions());
  await orders.startAllMicroservices();

  return {
    orders,
    get worker() {
      return fulfillment;
    },
    place: (sku: string) =>
      request(orders)
        .post('/orders')
        .set(ADA)
        .send({ customerEmail: 'ada@example.com', items: [{ sku, quantity: 2 }] }),
    settled: (id: string) =>
      eventually(
        () => request(orders).get(`/orders/${id}`).set(ADA).json<Order>(),
        (order) => order.status !== 'placed',
      ),
    /** Closes the worker alone, as when it crashes or is redeployed. */
    async stopWorker() {
      await fulfillment?.close();
      fulfillment = undefined;
    },
    async stop() {
      await orders.close();
      await fulfillment?.close();
      await withChannel(async (channel) => {
        for (const queue of queues) await channel.deleteQueue(queue);
      });

      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    },
  };
}
