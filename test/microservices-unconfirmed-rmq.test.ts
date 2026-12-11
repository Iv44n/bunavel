/**
 * `confirm: false` on the RabbitMQ transport: replies, events and requests resolve once
 * amqplib takes them, without the broker's confirm. Needs TEST_RMQ_URL; the default
 * (confirmed) is covered by the transport's own suites, apart from requests still queued
 * when the connection drops and options amqplib can't encode, checked here in both modes.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { Controller, Module } from 'bunavel';
import {
  EventPattern,
  MessagePattern,
  RmqRecordBuilder,
  RpcConnectionError,
  RpcException,
  type RmqTransportOptions,
} from 'bunavel/microservices';
import { until } from './fixtures/microservices-helpers';
import {
  RMQ_URL,
  closeRmq,
  rawAmqp,
  rmqClient,
  startRmq,
  uniqueQueue,
} from './fixtures/rmq-helpers';
import { FLOOD, KIB, proxyTo, rssGrowth, settledWithin } from './fixtures/unconfirmed-helpers';

const events: unknown[] = [];
const ran = new Set<number>();

@Controller()
class Svc {
  @MessagePattern('sum')
  sum(data: number[]) {
    return data.reduce((a, b) => a + b, 0);
  }
  @MessagePattern('count')
  async *count(n: number) {
    for (let i = 0; i < n; i++) yield i;
  }
  @MessagePattern('slow')
  async slow(ms: number) {
    await Bun.sleep(ms);

    return ms;
  }
  @MessagePattern('run')
  run({ i }: { i: number }) {
    ran.add(i);

    return i;
  }
  @MessagePattern('badReply')
  badReply(why: 'priority' | 'huge') {
    const options = why === 'huge' ? { headers: { a: 'x'.repeat(200_000) } } : { priority: 999 };

    return new RmqRecordBuilder(1).setOptions(options).build();
  }
  @EventPattern('event')
  event(data: unknown) {
    events.push(data);
  }
}
@Module({ controllers: [Svc] })
class SvcModule {}

const opened: Array<{ close(): Promise<void> }> = [];
/** Queues a test leaves behind (no consumer ever made them auto-delete). */
const queues = new Set<string>();

afterEach(async () => {
  for (const o of opened.splice(0).reverse()) await o.close().catch(() => {});

  // Servers and clients first: deleting a queue a server consumes would cancel its consumer.
  await closeRmq();

  if (queues.size) {
    const { conn } = await rawAmqp();

    for (const queue of queues) {
      const channel = await conn.createChannel();

      await channel.deleteQueue(queue).catch(() => {});
      await channel.close().catch(() => {});
    }

    queues.clear();
    await closeRmq();
  }

  events.length = 0;
  ran.clear();
});

const options = (queue: string, extra: RmqTransportOptions = {}): RmqTransportOptions => {
  queues.add(queue);

  return { queue, queueOptions: { autoDelete: true }, confirm: false, ...extra };
};

describe.skipIf(!RMQ_URL)('RMQ with confirm: false', () => {
  test('replies, streamed replies and events arrive', async () => {
    const queue = uniqueQueue('unconfirmed');

    await startRmq(SvcModule, options(queue));
    const client = rmqClient(options(queue));

    expect(await client.send('sum', [1, 2, 3])).toBe(6);
    const items: number[] = [];

    for await (const n of client.send<number>('count', 50)) items.push(n);

    expect(items).toEqual(Array.from({ length: 50 }, (_, i) => i));
    const all = await Promise.all(
      Array.from({ length: 256 }, (_, i) => client.send<number>('sum', [i, 1]).toPromise()),
    );

    expect(all).toEqual(Array.from({ length: 256 }, (_, i) => i + 1));

    for (let i = 0; i < 100; i++) await client.emit('event', i);

    await until(() => events.length === 100);
    expect(events).toEqual(Array.from({ length: 100 }, (_, i) => i));
  });

  test('emit resolves without the broker answering; a confirmed one waits for it', async () => {
    const proxy = await proxyTo(RMQ_URL!, opened);
    const via = options(uniqueQueue('unconfirmed-held'), { urls: [proxy.url('amqp')] });
    const unconfirmed = rmqClient(via);
    const confirmed = rmqClient({ ...via, confirm: true });

    await unconfirmed.connect();
    await confirmed.connect();
    proxy.hold();
    // Nothing from the broker gets through: no confirm can arrive.
    await unconfirmed.emit('event', 1);
    const waiting = confirmed.emit('event', 2);

    expect(await settledWithin(waiting, 300)).toBe(false);
    proxy.release();
    await waiting;
  });

  test('emit and send fail at once on a lost connection', async () => {
    const proxy = await proxyTo(RMQ_URL!, opened);
    const client = rmqClient(
      options(uniqueQueue('unconfirmed-lost'), {
        urls: [proxy.url('amqp')],
        socketOptions: { reconnectTimeInSeconds: 60 },
      }),
    );

    await client.connect();
    proxy.drop();
    await until(() => !client.connected);
    await expect(client.emit('event', 1)).rejects.toBeInstanceOf(RpcConnectionError);
    await expect(client.send('sum', [1]).toPromise()).rejects.toBeInstanceOf(RpcConnectionError);
  });

  test('a request in flight fails when the connection drops, with a reply queue of its own', async () => {
    const queue = uniqueQueue('unconfirmed-replyq');
    const replyQueue = `${queue}.replies`;

    await startRmq(SvcModule, options(queue));
    const proxy = await proxyTo(RMQ_URL!, opened);
    const client = rmqClient(
      options(queue, {
        urls: [proxy.url('amqp')],
        replyQueue,
        socketOptions: { reconnectTimeInSeconds: 60 },
      }),
      30_000,
    );

    queues.add(replyQueue);
    const { channel } = await rawAmqp();

    await channel.assertQueue(replyQueue, { autoDelete: true });
    expect(await client.send('sum', [2, 2])).toBe(4);
    const pending = client
      .send('slow', 500)
      .toPromise()
      .catch((e: unknown) => e);

    await Bun.sleep(50);
    proxy.drop();
    expect(await pending).toBeInstanceOf(RpcConnectionError);
  });

  test(`a flood of ${FLOOD} events keeps memory bounded`, async () => {
    const queue = uniqueQueue('unconfirmed-flood');
    // The broker keeps only the newest 1000: the queue doesn't grow either.
    const client = rmqClient(options(queue, { queueOptions: { maxLength: 1000 } }));

    await client.connect();
    const growth = await rssGrowth(async () => {
      for (let i = 0; i < FLOOD; i++) await client.emit('event', KIB);
    });

    // Publishing past a full channel buffer, it grows by over 500 MiB. The bound leaves room for
    // what the rest of a full run allocates in this process meanwhile (136 MiB was seen there).
    expect(growth).toBeLessThan(256);
    const { channel } = await rawAmqp();
    let ready = 0;

    for (let i = 0; i < 200 && ready !== 1000; i++, await Bun.sleep(25))
      ready = (await channel.checkQueue(queue)).messageCount;

    expect(ready).toBe(1000);
  }, 120_000);
});

describe.skipIf(!RMQ_URL)('RMQ, confirmed or not', () => {
  for (const [mode, extra] of [
    ['confirmed, direct reply-to', { confirm: true }],
    ['unconfirmed, a reply queue of its own', { confirm: false, replyQueue: 'own' }],
  ] as const)
    test(`requests still queued when the connection drops are answered after it (${mode})`, async () => {
      const queue = uniqueQueue('queued-at-drop');

      await startRmq(SvcModule, options(queue));
      const proxy = await proxyTo(RMQ_URL!, opened);
      const replyQueue = 'replyQueue' in extra ? `${queue}.replies` : undefined;

      if (replyQueue) {
        queues.add(replyQueue);
        const { channel } = await rawAmqp();

        await channel.assertQueue(replyQueue, { autoDelete: false });
      }

      const client = rmqClient(
        options(queue, {
          ...extra,
          replyQueue,
          urls: [proxy.url('amqp')],
          socketOptions: { reconnectTimeInSeconds: 1 },
        }),
        15_000,
      );

      await client.connect();
      const pad = 'x'.repeat(32 * 1024);
      let answered = 0;
      const failed: number[] = [];
      const requests = Array.from({ length: 2000 }, (_, i) =>
        client
          .send('run', { i, pad })
          .toPromise()
          .then(
            () => answered++,
            (error: unknown) => {
              expect(error).toBeInstanceOf(RpcConnectionError);
              failed.push(i);
            },
          ),
      );

      // Most of them are still queued in amqp-connection-manager (the channel's buffer is full).
      await Bun.sleep(5);
      proxy.drop();
      await Promise.all(requests);
      expect(answered + failed.length).toBe(2000);
      // Queued requests went out after the reconnect: answered, not failed.
      expect(answered).toBeGreaterThan(0);
    }, 30_000);

  for (const confirm of [true, false])
    test(`an option amqplib can't encode fails the send (confirm: ${confirm})`, async () => {
      const queue = uniqueQueue('bad-options');

      await startRmq(SvcModule, options(queue, { confirm }));
      const client = rmqClient(options(queue, { confirm }));
      const bad = (o: Record<string, unknown>) => new RmqRecordBuilder('x').setOptions(o).build();

      await expect(client.emit('event', bad({ priority: 999 }))).rejects.toBeInstanceOf(TypeError);
      await expect(client.emit('event', bad({ headers: { a: Symbol('x') } }))).rejects.toThrow(
        'headers.a',
      );
      await expect(client.emit('event', bad({ timestamp: -1 }))).rejects.toBeInstanceOf(TypeError);
      await expect(client.emit('event', bad({ expiration: null }))).rejects.toThrow('expiration');
      await expect(client.emit('event', bad({ headers: { a: [1, undefined] } }))).rejects.toThrow(
        'headers.a.1',
      );
      await expect(
        client.emit('event', bad({ headers: { a: { ['k'.repeat(300)]: 1 } } })),
      ).rejects.toBeInstanceOf(RangeError);
      // Not checked up front: amqplib throws, and the publish fails rather than hang.
      await expect(
        client.emit('event', bad({ headers: { a: 'x'.repeat(200_000) } })),
      ).rejects.toThrow("can't be encoded");
      await expect(
        client.emit('event', bad({ headers: { a: { '!': 'nope', value: 1 } } })),
      ).rejects.toThrow("can't be encoded");
      await expect(client.send('sum', bad({ priority: 999 })).toPromise()).rejects.toBeInstanceOf(
        TypeError,
      );
      // The channel is still fine.
      expect(await client.send('sum', [1, 2])).toBe(3);

      // A handler's reply with such an option is answered with an internal error.
      for (const why of ['priority', 'huge']) {
        const reply = await client
          .send('badReply', why)
          .toPromise()
          .catch((e: unknown) => e);

        expect((reply as RpcException).getError()).toEqual({
          status: 'error',
          message: 'Internal server error',
        });
      }

      expect(await client.send('sum', [2, 2])).toBe(4);
    });
});
