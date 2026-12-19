// RMQ socket write batching against a broker (TEST_RMQ_URL): ordering, large payloads,
// reconnects, heartbeats, the batchWrites option and closing mid-burst.
import { afterEach, describe, expect, test } from 'bun:test';
import { Controller, Module } from 'bunavel';
import { EventPattern, MessagePattern } from 'bunavel/microservices';
import type net from 'node:net';
import { openManager } from '../packages/microservices/src/transports/rmq/rmq-connection';
import {
  batchConnectionWrites,
  isBatched,
} from '../packages/microservices/src/transports/rmq/rmq-socket-batching';
import { until } from './fixtures/microservices-helpers';
import {
  RMQ_URL,
  closeRmq,
  rawAmqp,
  rmqClient,
  startRmq,
  uniqueQueue,
} from './fixtures/rmq-helpers';

const order: number[] = [];

@Controller()
class Batching {
  @MessagePattern('echo')
  echo(data: unknown) {
    return data;
  }
  @EventPattern('seq')
  seq(n: number) {
    order.push(n);
  }
}
@Module({ controllers: [Batching] })
class BatchingModule {}

describe.skipIf(!RMQ_URL)('RMQ socket write batching', () => {
  afterEach(async () => {
    order.length = 0;
    await closeRmq();
  });

  test('interleaved events and requests arrive in order and all get replies', async () => {
    const queue = uniqueQueue('batch-order');

    await startRmq(BatchingModule, { queue });
    const client = rmqClient({ queue });

    await client.connect();
    const N = 3000;
    const replies: Promise<unknown>[] = [];
    const emits: Promise<void>[] = [];

    for (let i = 0; i < N; i++) {
      emits.push(client.emit('seq', i));

      if (i % 3 === 0) replies.push(client.send('echo', { i }).then((r) => r));
    }

    await Promise.all(emits);
    const got = (await Promise.all(replies)) as Array<{ i: number }>;

    expect(got.map((r) => r.i)).toEqual(Array.from({ length: N / 3 }, (_, k) => k * 3));
    await until(() => order.length === N, 10_000);
    expect(order).toEqual(Array.from({ length: N }, (_, i) => i));
  }, 30_000);

  test('channels sharing one batched connection each keep their order', async () => {
    const { conn } = await rawAmqp();
    const model = conn as unknown as object;

    expect(batchConnectionWrites(model)).toBe(true);
    const channels = await Promise.all([1, 2, 3].map(() => conn.createChannel()));
    const queues = await Promise.all(
      channels.map(async (ch) => (await ch.assertQueue('', { exclusive: true })).queue),
    );
    const seen = queues.map(() => [] as number[]);

    await Promise.all(
      channels.map((ch, c) =>
        ch.consume(queues[c]!, (m) => m && seen[c]!.push(Number(m.content.toString())), {
          noAck: true,
        }),
      ),
    );
    const N = 2000;

    for (let i = 0; i < N; i++)
      for (const [c, ch] of channels.entries()) ch.sendToQueue(queues[c]!, Buffer.from(String(i)));

    await until(() => seen.every((s) => s.length === N), 10_000);

    for (const s of seen) expect(s).toEqual(Array.from({ length: N }, (_, i) => i));
  }, 30_000);

  test('a payload over 1 MB goes through intact', async () => {
    const queue = uniqueQueue('batch-large');

    await startRmq(BatchingModule, { queue });
    const client = rmqClient({ queue }, 20_000);
    const big = { blob: Buffer.alloc(3 * 1024 * 1024, 'ab').toString(), n: 7 };
    const [a, b] = await Promise.all([client.send('echo', big), client.send('echo', { n: 1 })]);

    expect(a).toEqual(big);
    expect(b).toEqual({ n: 1 });
  }, 30_000);

  test('every connection the manager opens is batched, again after a reconnect', async () => {
    const { manager } = await openManager({ urls: [RMQ_URL!] });

    try {
      manager.on('error', () => {});
      await until(() => manager.isConnected(), 5000);
      const first = manager.connection;

      expect(isBatched(first)).toBe(true);
      // Drop the socket under amqplib, as a reset would (an error; destroy() alone emits only
      // 'close', which amqplib doesn't watch): the manager reconnects on a new one.
      (first as { connection: { stream: net.Socket } }).connection.stream.destroy(
        new Error('dropped'),
      );
      await until(() => manager.isConnected() && manager.connection !== first, 15_000);
      expect(isBatched(manager.connection)).toBe(true);
    } finally {
      await manager.close();
    }
  }, 30_000);

  test('batchWrites: false leaves the connection as amqplib writes it', async () => {
    const { manager } = await openManager({ urls: [RMQ_URL!], batchWrites: false });

    try {
      manager.on('error', () => {});
      await until(() => manager.isConnected(), 5000);
      expect(isBatched(manager.connection)).toBe(false);
    } finally {
      await manager.close();
    }
  });

  test('heartbeats keep an idle batched connection open', async () => {
    const url = new URL(RMQ_URL!);

    url.searchParams.set('heartbeat', '1');
    const { manager } = await openManager({ urls: [url.toString()] });

    try {
      manager.on('error', () => {});
      await until(() => manager.isConnected(), 5000);
      const first = manager.connection;

      expect(isBatched(first)).toBe(true);
      // Three missed heartbeats would close it; idle for longer than that.
      await Bun.sleep(3500);
      expect(manager.isConnected()).toBe(true);
      expect(manager.connection).toBe(first);
    } finally {
      await manager.close();
    }
  }, 15_000);

  test('closing with publishes still queued raises nothing unhandled', async () => {
    const queue = uniqueQueue('batch-close');

    await startRmq(BatchingModule, { queue });
    const unhandled: unknown[] = [];
    const onUnhandled = (e: unknown) => unhandled.push(e);

    process.on('unhandledRejection', onUnhandled);
    process.on('uncaughtException', onUnhandled);

    try {
      for (const dropSocket of [false, true]) {
        const client = rmqClient({ queue });

        await client.connect();
        const pending: Promise<unknown>[] = [];

        for (let i = 0; i < 500; i++) {
          pending.push(client.emit('seq', i).catch(() => {}));
          pending.push(
            client.send('echo', i).then(
              () => {},
              () => {},
            ),
          );
        }

        // A few microtasks on, the frames sit in amqplib's channel buffers, the muxer's pass
        // not run yet.
        for (let k = 0; k < 5; k++) await Promise.resolve();

        if (dropSocket) {
          const transport = (
            client as unknown as { transport: { manager: { connection: unknown } } }
          ).transport;

          (
            transport.manager.connection as { connection: { stream: net.Socket } }
          ).connection.stream.destroy();
        }

        await client.close();
        await Promise.all(pending);
      }

      await Bun.sleep(100);
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
      process.off('uncaughtException', onUnhandled);
    }
  }, 30_000);
});
