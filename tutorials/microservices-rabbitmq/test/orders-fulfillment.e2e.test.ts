import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { connect } from 'amqplib';
import { rmqConfig } from '@app/contracts';
import { WarehouseService } from '../apps/fulfillment/src/fulfillment/warehouse.service';
import type { Order } from '../apps/orders/src/orders/interfaces/order.interface';
import { RMQ_URL, deadLetters, eventually, messageCount, startApps } from './broker';

if (!RMQ_URL) console.warn('Skipping the RabbitMQ e2e tests: TEST_RMQ_URL is not set');

type Apps = Awaited<ReturnType<typeof startApps>>;

describe.skipIf(!RMQ_URL)('orders and fulfillment over RabbitMQ', () => {
  let apps: Apps;

  beforeAll(async () => {
    apps = await startApps();
  });

  afterAll(() => apps?.stop());

  test('quotes, places and ships an order', async () => {
    const order = await apps.place('mug').expect(201).json<Order>();

    expect(order).toMatchObject({ status: 'placed', quote: { shippingCents: 649, etaDays: 2 } });
    expect(await apps.settled(order.id)).toMatchObject({
      status: 'shipped',
      trackingNumber: `TRK-${order.id.slice(0, 8).toUpperCase()}`,
    });
  });

  test('retries a transient failure once', async () => {
    const order = await apps.place('flaky-lamp').expect(201).json<Order>();

    expect((await apps.settled(order.id)).status).toBe('shipped');
    expect(apps.worker!.get(WarehouseService).attemptsFor(order.id)).toBe(2);
  });

  test('dead-letters an order that keeps failing, and tells the orders API', async () => {
    const order = await apps.place('broken-chair').expect(201).json<Order>();

    expect(await apps.settled(order.id)).toMatchObject({
      status: 'failed',
      failureReason: 'No such product: broken-chair',
    });

    const dead = await eventually(deadLetters, (all) =>
      all.some((m) => (m.body.data as { orderId?: string }).orderId === order.id),
    );

    expect(dead.find((m) => (m.body.data as { orderId?: string }).orderId === order.id)).toEqual({
      body: expect.objectContaining({ pattern: 'order.placed' }),
      reason: 'rejected',
    });
  });

  test('dead-letters a message its schema refuses', async () => {
    const connection = await connect(RMQ_URL!);
    const channel = await connection.createConfirmChannel();
    const body = { pattern: 'order.placed', data: { orderId: 'not-a-uuid' } };

    channel.sendToQueue(rmqConfig().ordersQueue, Buffer.from(JSON.stringify(body)));
    await channel.waitForConfirms();
    await connection.close();
    await eventually(deadLetters, (all) =>
      all.some((m) => (m.body.data as { orderId?: string }).orderId === 'not-a-uuid'),
    );
  });
});

describe.skipIf(!RMQ_URL)('acknowledgements', () => {
  test('every message is settled: nothing is waiting once the worker stops', async () => {
    const apps = await startApps();

    try {
      const order = await apps.place('mug').expect(201).json<Order>();

      await apps.settled(order.id);
      await apps.stopWorker();

      const { quotesQueue, ordersQueue, ordersEventsQueue } = rmqConfig();

      expect(await messageCount(quotesQueue)).toBe(0);
      expect(await messageCount(ordersQueue)).toBe(0);
      expect(await messageCount(ordersEventsQueue)).toBe(0);
    } finally {
      await apps.stop();
    }
  });
});

describe.skipIf(!RMQ_URL)('request expiry', () => {
  test('without a worker, a quote request times out and expires in the queue', async () => {
    const apps = await startApps({ worker: false });

    try {
      await apps
        .place('mug')
        .expect(504, { statusCode: 504, message: 'Fulfillment did not answer in time' });
      // The broker drops the expired request: no worker answers it later.
      await eventually(
        () => messageCount(rmqConfig().quotesQueue),
        (n) => n === 0,
      );
    } finally {
      await apps.stop();
    }
  });
});
