/**
 * RMQ acknowledgement edge cases: a backlog at startup and after a reconnect is not requeued,
 * a message refused before its handler runs is dead-lettered, a message is never settled
 * twice, and ack()/nack() do nothing under `noAck: true`.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { z } from 'zod';
import { Controller, Module, UseGuards } from 'bunavel';
import { EventPattern, MessagePattern, RmqContext, RpcException } from 'bunavel/microservices';
import { until } from './fixtures/microservices-helpers';
import {
  RMQ_MANAGEMENT_URL,
  RMQ_URL,
  closeAllConnections,
  closeRmq,
  deadLetters,
  rawAmqp,
  rmqClient,
  startRmq,
  uniqueQueue,
} from './fixtures/rmq-helpers';

const log: Array<{ n: unknown; redelivered: boolean }> = [];
const acks: boolean[] = [];

class Deny {
  canActivate() {
    return false;
  }
}

@Controller()
class Work {
  @EventPattern('job')
  job(n: number, ctx: RmqContext) {
    log.push({ n, redelivered: ctx.getMessage().fields.redelivered });
    acks.push(ctx.ack());
  }
  @EventPattern('twice')
  twice(n: number, ctx: RmqContext) {
    log.push({ n, redelivered: ctx.getMessage().fields.redelivered });
    acks.push(ctx.ack(), ctx.ack(), ctx.nack());
  }
  @UseGuards(Deny)
  @MessagePattern('guarded')
  guarded(_: unknown, ctx: RmqContext) {
    ctx.ack();

    return 'never';
  }
  @MessagePattern('typed', { schema: z.object({ n: z.number() }) })
  typed(data: { n: number }, ctx: RmqContext) {
    ctx.ack();

    return data.n;
  }
}
@Module({ controllers: [Work] })
class WorkModule {}

const durable = { durable: true, autoDelete: false };
const cleanups: Array<() => Promise<unknown>> = [];

afterEach(async () => {
  await closeRmq();

  for (const fn of cleanups.splice(0)) await fn().catch(() => {});

  log.length = 0;
  acks.length = 0;
});

function durableQueue(name: string): string {
  const queue = uniqueQueue(name);

  cleanups.push(async () => {
    const { channel } = await rawAmqp();

    await channel.deleteQueue(queue);
    await closeRmq();
  });

  return queue;
}

/** Publishes `count` job events straight to the queue. */
async function preload(queue: string, count: number, pattern = 'job') {
  const { channel } = await rawAmqp();

  await channel.assertQueue(queue, durable);

  for (let i = 0; i < count; i++)
    channel.sendToQueue(queue, Buffer.from(JSON.stringify({ pattern, data: i })));

  // The channel's commands run in order: once this answers, the messages are queued.
  await channel.checkQueue(queue);
}

describe.skipIf(!RMQ_URL)('RMQ acknowledgements', () => {
  test('a backlog at startup is handled, not requeued (redelivered: false)', async () => {
    const queue = durableQueue('backlog');

    await preload(queue, 20);
    await startRmq(WorkModule, { queue, noAck: false, prefetchCount: 10, queueOptions: durable });
    await until(() => log.length === 20);
    await Bun.sleep(100);
    expect(log).toHaveLength(20);
    expect(log.filter((x) => x.redelivered)).toEqual([]);
  });

  test('refused before the handler runs: answered and dead-lettered (guard, schema)', async () => {
    const queue = uniqueQueue('refused');
    const dead = await deadLetters(queue);

    cleanups.push(dead.cleanup);
    // prefetchCount 1: a refused message left unacked would stall everything behind it.
    await startRmq(WorkModule, {
      queue,
      noAck: false,
      prefetchCount: 1,
      queueOptions: dead.queueOptions,
    });
    const client = rmqClient({ queue, queueOptions: dead.queueOptions });
    const denied = await client
      .send('guarded', 1)
      .toPromise()
      .catch((e: unknown) => e);

    expect((denied as RpcException).getError()).toEqual({
      status: 'error',
      message: 'Forbidden resource',
    });
    const invalid = await client
      .send('typed', { n: 'x' })
      .toPromise()
      .catch((e: unknown) => e);

    expect((invalid as RpcException).getError()).toMatchObject({ message: 'Validation failed' });
    expect(await client.send('typed', { n: 3 })).toBe(3);
    await until(() => dead.received.length === 2);
    expect(dead.received.map((m) => (m as { pattern: string }).pattern).sort()).toEqual([
      'guarded',
      'typed',
    ]);
  });

  test('a message is settled once: a second ack or nack returns false, the channel lives', async () => {
    const queue = durableQueue('twice');

    await startRmq(WorkModule, { queue, noAck: false, queueOptions: durable });
    const client = rmqClient({ queue, queueOptions: durable });

    await client.emit('twice', 1);
    await client.emit('twice', 2);
    await until(() => log.length === 2);
    expect(acks).toEqual([true, false, false, true, false, false]);
    expect(log.every((x) => !x.redelivered)).toBe(true);
  });

  test('noAck: true: ack() and nack() do nothing and the channel lives', async () => {
    const queue = durableQueue('autoack');

    await startRmq(WorkModule, { queue, queueOptions: durable });
    const client = rmqClient({ queue, queueOptions: durable });

    await client.emit('job', 1);
    await client.emit('job', 2);
    await until(() => log.length === 2);
    expect(acks).toEqual([false, false]);
  });
});

describe.skipIf(!RMQ_URL || !RMQ_MANAGEMENT_URL)('RMQ acknowledgements across a reconnect', () => {
  test('a backlog waiting when the server reconnects is not requeued', async () => {
    const queue = durableQueue('reconnect-backlog');

    await startRmq(WorkModule, {
      queue,
      noAck: false,
      prefetchCount: 10,
      queueOptions: durable,
      socketOptions: { reconnectTimeInSeconds: 2, heartbeatIntervalInSeconds: 1 },
    });
    await rmqClient({ queue, queueOptions: durable }).emit('job', -1);
    await until(() => log.length === 1);
    expect(await closeAllConnections(2)).toBeGreaterThanOrEqual(2);
    // Queued while the server is away: the broker sends them as soon as it consumes again.
    await preload(queue, 20);
    await until(() => log.length === 21, 10_000);
    await Bun.sleep(100);
    expect(log.filter((x) => x.redelivered)).toEqual([]);
  }, 20_000);
});
