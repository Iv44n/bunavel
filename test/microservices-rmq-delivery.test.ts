/**
 * The RMQ transport's delivery guarantees, against a real broker: acks, nacks and requeues
 * with `noAck: false`, prefetch, competing consumers, durability, draining and reconnects.
 * TEST_RMQ_MANAGEMENT_URL enables the connection-loss case, TEST_RMQ_RESTART (a shell
 * command restarting the broker) the broker-restart cases.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { SQL } from 'bun';
import { Bunavel, Controller, Module } from 'bunavel';
import {
  ClientsModule,
  EventPattern,
  MessagePattern,
  RmqContext,
  RpcConnectionError,
  RpcException,
  Transport,
} from 'bunavel/microservices';
import { Outbox, OutboxModule, OutboxRelay, microservicePublisher } from 'bunavel/outbox';
import { until } from './fixtures/microservices-helpers';
import {
  RMQ_MANAGEMENT_URL,
  RMQ_RESTART,
  RMQ_URL,
  closeAllConnections,
  closeRmq,
  deadLetters,
  rawAmqp,
  readyCount,
  rmqClient,
  startRmq,
  uniqueQueue,
} from './fixtures/rmq-helpers';

type Mode = 'ack' | 'nack' | 'throw' | 'rpc' | 'slow-ack' | 'leave';
const log: Array<{ n: unknown; redelivered: boolean }> = [];
let mode: Mode = 'ack';
let active = 0;
let maxActive = 0;
let failCharges = 0;
const acks: boolean[] = [];

@Controller()
class Jobs {
  @EventPattern('job')
  async job(n: number, ctx: RmqContext) {
    log.push({ n, redelivered: ctx.getMessage().fields.redelivered });
    active++;
    maxActive = Math.max(maxActive, active);

    try {
      if (mode === 'slow-ack') await Bun.sleep(60);

      if (mode === 'throw') throw new Error('boom');

      if (mode === 'rpc') throw new RpcException('refused');

      if (mode === 'nack') return void ctx.nack({ requeue: !ctx.getMessage().fields.redelivered });

      if (mode === 'leave') return;

      ctx.getChannelRef().ack(ctx.getMessage());
    } finally {
      active--;
    }
  }
  @MessagePattern('slow')
  async slow(ms: number, ctx: RmqContext) {
    await Bun.sleep(ms);
    acks.push(ctx.ack());

    return ms;
  }
  @MessagePattern({ cmd: 'charge' })
  charge(data: unknown, ctx: RmqContext) {
    ctx.ack();

    if (failCharges > 0) {
      failCharges--;
      throw new RpcException('card declined');
    }

    log.push({ n: data, redelivered: false });

    return 'ok';
  }
}
@Module({ controllers: [Jobs] })
class JobsModule {}

const durable = { durable: true, autoDelete: false };

const reset = (m: Mode) => {
  mode = m;
  log.length = 0;
  active = 0;
  maxActive = 0;
};

const ns = (xs: typeof log) => xs.map((x) => x.n as number).sort((a, b) => a - b);

const cleanups: Array<() => Promise<unknown>> = [];

afterEach(async () => {
  await closeRmq();

  for (const fn of cleanups.splice(0)) await fn().catch(() => {});
});

/** A durable queue deleted after the test. */
function durableQueue(name: string): string {
  const queue = uniqueQueue(name);

  cleanups.push(async () => {
    const { channel } = await rawAmqp();

    await channel.deleteQueue(queue);
    await closeRmq();
  });

  return queue;
}

describe.skipIf(!RMQ_URL)('RMQ delivery with noAck: false', () => {
  test('acked once: not delivered again after a restart', async () => {
    const queue = durableQueue('ack');

    reset('ack');
    const { app } = await startRmq(JobsModule, { queue, noAck: false, queueOptions: durable });
    const client = rmqClient({ queue, queueOptions: durable });

    for (let i = 0; i < 5; i++) await client.emit('job', i);

    await until(() => log.length === 5);
    await app.close();
    await startRmq(JobsModule, { queue, noAck: false, queueOptions: durable });
    await Bun.sleep(200);
    expect(ns(log)).toEqual([0, 1, 2, 3, 4]);
  });

  test('ctx.nack() requeues: the message comes back redelivered', async () => {
    const queue = durableQueue('nack');

    reset('nack');
    await startRmq(JobsModule, { queue, noAck: false, queueOptions: durable });
    await rmqClient({ queue, queueOptions: durable }).emit('job', 1);
    await until(() => log.length === 2);
    expect(log).toEqual([
      { n: 1, redelivered: false },
      { n: 1, redelivered: true },
    ]);
  });

  test('a handler that throws leaves the message unacked: redelivered on restart', async () => {
    const queue = durableQueue('throw');

    reset('throw');
    const { app } = await startRmq(JobsModule, { queue, noAck: false, queueOptions: durable });

    await rmqClient({ queue, queueOptions: durable }).emit('job', 7);
    await until(() => log.length === 1);
    await Bun.sleep(50);
    expect(log).toHaveLength(1); // held, not requeued
    await app.close();
    reset('ack');
    await startRmq(JobsModule, { queue, noAck: false, queueOptions: durable });
    await until(() => log.length === 1);
    expect(log).toEqual([{ n: 7, redelivered: true }]);
  });

  test('nackOnInternalError: an internal error is dead-lettered, an RpcException is not', async () => {
    const queue = uniqueQueue('internal');
    const dead = await deadLetters(queue);

    cleanups.push(dead.cleanup);
    reset('throw');
    const options = {
      queue,
      noAck: false,
      nackOnInternalError: true,
      queueOptions: dead.queueOptions,
    };
    const { app } = await startRmq(JobsModule, options);
    const client = rmqClient({ queue, queueOptions: dead.queueOptions });

    await client.emit('job', 1);
    await until(() => dead.received.length === 1);
    expect((dead.received[0] as { data: unknown }).data).toBe(1);
    mode = 'rpc';
    await client.emit('job', 2);
    await until(() => log.length === 2);
    await Bun.sleep(100);
    expect(dead.received).toHaveLength(1); // the RpcException left it unacked
    await app.close();
  });

  test('prefetchCount bounds the handlers running at once', async () => {
    const queue = durableQueue('prefetch');

    reset('slow-ack');
    await startRmq(JobsModule, { queue, noAck: false, prefetchCount: 2, queueOptions: durable });
    const client = rmqClient({ queue, queueOptions: durable });

    await Promise.all(Array.from({ length: 10 }, (_, i) => client.emit('job', i)));
    await until(() => log.length === 10, 5000);
    expect(maxActive).toBe(2);
    expect(ns(log)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });

  test('two consumers share a queue: each message is handled once', async () => {
    const queue = durableQueue('shared');

    reset('slow-ack');
    const options = { queue, noAck: false, prefetchCount: 1, queueOptions: durable };

    await startRmq(JobsModule, options);
    await startRmq(JobsModule, options);
    const client = rmqClient({ queue, queueOptions: durable });

    await Promise.all(Array.from({ length: 12 }, (_, i) => client.emit('job', i)));
    await until(() => log.length === 12, 5000);
    await Bun.sleep(100);
    expect(ns(log)).toEqual(Array.from({ length: 12 }, (_, i) => i));
    expect(maxActive).toBe(2); // one at a time on each consumer, both busy
  });

  test('persistent messages in a durable queue wait for a server that is down', async () => {
    const queue = durableQueue('durable');

    reset('ack');
    const { app } = await startRmq(JobsModule, { queue, noAck: false, queueOptions: durable });

    await app.close();
    const client = rmqClient({ queue, queueOptions: durable, persistent: true });

    for (let i = 0; i < 3; i++) await client.emit('job', i);

    expect(await readyCount(queue)).toBe(3);
    await startRmq(JobsModule, { queue, noAck: false, queueOptions: durable });
    await until(() => log.length === 3);
    expect(ns(log)).toEqual([0, 1, 2]);
  });

  test('close() drains: the handler in flight acks and replies, the rest stay queued', async () => {
    const queue = durableQueue('drain');

    reset('slow-ack');
    const { app } = await startRmq(JobsModule, {
      queue,
      noAck: false,
      prefetchCount: 3,
      queueOptions: durable,
    });
    const client = rmqClient({ queue, queueOptions: durable });
    const reply = client.send('slow', 150).toPromise();

    for (let i = 0; i < 6; i++) await client.emit('job', i);

    await until(() => log.length >= 1);
    await app.close();
    expect(await reply).toBe(150);
    const handled = log.length;

    // Nothing handled before close() is delivered again; nothing else was lost.
    reset('ack');
    await startRmq(JobsModule, { queue, noAck: false, queueOptions: durable });
    await until(() => log.length === 6 - handled);
    await Bun.sleep(100);
    expect(log.length + handled).toBe(6);
  });

  test('close() past drainTimeout: an unacked message is redelivered, not lost', async () => {
    const queue = durableQueue('cutoff');

    reset('ack');
    const first = await startRmq(JobsModule, { queue, noAck: false, queueOptions: durable }, 30);
    const client = rmqClient({ queue, queueOptions: durable }, 2000);

    acks.length = 0;
    const reply = client.send('slow', 300).toPromise();

    await Bun.sleep(50);
    await first.app.close();
    // Redelivered to the next server, which answers the request.
    const second = await startRmq(JobsModule, { queue, noAck: false, queueOptions: durable });

    expect(await reply).toBe(300);
    await until(() => acks.length === 2);
    // The first handler's late ack hit a closed channel: false, not a throw; its reply is dropped.
    expect(acks.sort()).toEqual([false, true]);
    expect(first.logs.errors).toEqual([]);
    expect(second.logs.errors).toEqual([]);
    expect(await readyCount(queue)).toBe(0);
  });
});

describe.skipIf(!RMQ_URL)('RMQ outbox publisher', () => {
  test('send: a failed handler retries the message', async () => {
    const queue = durableQueue('outbox');

    reset('ack');
    failCharges = 1;
    await startRmq(JobsModule, { queue, noAck: false, queueOptions: durable });
    const sql = new SQL(':memory:');

    @Module({
      imports: [
        ClientsModule.register([
          {
            name: 'JOBS',
            transport: Transport.RMQ,
            options: { urls: [RMQ_URL!], queue, queueOptions: durable },
          },
        ]),
        OutboxModule.forRoot({
          sql,
          logger: { debug() {}, warn() {}, error() {} },
          relay: { enabled: false },
          publishers: {
            jobs: microservicePublisher({
              client: 'JOBS',
              mode: 'send',
              pattern: () => ({ cmd: 'charge' }),
            }),
          },
          retry: { backoff: { delay: 1, jitter: 'none' } },
        }),
      ],
    })
    class AppModule {}
    const app = await Bunavel.create(AppModule);

    cleanups.unshift(async () => {
      await app.close();
      await sql.close();
    });
    await app.init();
    const outbox = app.get(Outbox);

    await outbox.transaction((tx) => outbox.add(tx, { topic: 'charge', payload: { cents: 5 } }));
    const relay = app.get(OutboxRelay);

    expect((await relay.runOnce()).retried).toBe(1);
    await Bun.sleep(5);
    expect((await relay.runOnce()).published).toBe(1);
    expect(log).toEqual([{ n: { cents: 5 }, redelivered: false }]);
  });
});

describe.skipIf(!RMQ_URL || !RMQ_MANAGEMENT_URL)('RMQ connection loss', () => {
  test('requests in flight fail, then server and client reconnect on their own', async () => {
    const queue = durableQueue('lost');

    reset('ack');
    const { logs } = await startRmq(
      JobsModule,
      {
        queue,
        noAck: false,
        queueOptions: durable,
        socketOptions: { reconnectTimeInSeconds: 0.2, heartbeatIntervalInSeconds: 1 },
      },
      100,
    );
    const client = rmqClient(
      { queue, queueOptions: durable, socketOptions: { reconnectTimeInSeconds: 0.2 } },
      20_000,
    );

    expect(await client.send('slow', 1)).toBe(1);
    const pending = client
      .send('slow', 8000)
      .toPromise()
      .catch((e: unknown) => e);

    expect(await closeAllConnections(2)).toBeGreaterThanOrEqual(2);
    expect(await pending).toBeInstanceOf(RpcConnectionError);
    await until(() => client.connected, 5000);
    // Waits in the queue until the server has reconnected too.
    expect(await client.send('slow', 1)).toBe(1);
    expect(logs.warnings.some((w) => w.includes('disconnected'))).toBe(true);
  }, 30_000);
});

describe.skipIf(!RMQ_URL || !RMQ_RESTART)('RMQ broker restart', () => {
  test('persistent messages survive it, and the server reconnects and consumes them', async () => {
    const queue = durableQueue('restart');

    reset('leave');
    await startRmq(JobsModule, {
      queue,
      noAck: false,
      queueOptions: durable,
      socketOptions: { reconnectTimeInSeconds: 0.5, heartbeatIntervalInSeconds: 1 },
    });
    // Delivered and left unacknowledged: the broker keeps them (persistent, durable queue).
    const client = rmqClient(
      {
        queue,
        queueOptions: durable,
        persistent: true,
        socketOptions: { reconnectTimeInSeconds: 0.5 },
      },
      10_000,
    );

    for (let i = 0; i < 3; i++) await client.emit('job', i);

    await until(() => log.length === 3);
    log.length = 0;
    mode = 'ack';
    const restart = Bun.spawn(['sh', '-c', RMQ_RESTART!], { stdout: 'ignore', stderr: 'pipe' });

    expect(await restart.exited).toBe(0);
    // The unacked deliveries are redelivered to the reconnected server.
    await until(() => log.length === 3, 60_000);
    expect(ns(log)).toEqual([0, 1, 2]);
    // And the client is usable again.
    await until(() => client.connected, 30_000);
    expect(await client.send('slow', 1)).toBe(1);
  }, 90_000);
});
