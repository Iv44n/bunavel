/**
 * The Kafka transport's delivery guarantees against a real broker (TEST_KAFKA_BROKERS):
 * consumer groups, ordering within a partition, concurrency across partitions, commits after
 * the handler, redelivery after a crash, draining, and reconnecting after a broker restart (TEST_KAFKA_RESTART, a shell command restarting it).
 */
import { afterAll, afterEach, describe, expect, test } from 'bun:test';
import { Controller, Module } from 'bunavel';
import { EventPattern, KafkaContext, MessagePattern } from 'bunavel/microservices';
import { until } from './fixtures/microservices-helpers';
import {
  KAFKA_BROKERS,
  type Seen,
  closeKafka,
  createTopics,
  dropTopics,
  eventModule,
  groupOf,
  kafkaClient,
  startKafka,
  topic,
} from './fixtures/kafka-helpers';

const RESTART = process.env.TEST_KAFKA_RESTART;

afterEach(closeKafka);
afterAll(dropTopics);

describe.skipIf(!KAFKA_BROKERS)('Kafka delivery', () => {
  test('a consumer group shares the partitions: each record is handled once', async () => {
    const t = topic('group');

    await createTopics([t], 4, false);
    const seen: Seen[] = [];

    await startKafka(
      eventModule(t, 'a', seen, () => 0),
      groupOf(t),
    );
    await startKafka(
      eventModule(t, 'b', seen, () => 0),
      groupOf(t),
    );
    const client = kafkaClient({ producerOnlyMode: true });
    const ids = Array.from({ length: 40 }, (_, i) => `m${i}`);

    for (const id of ids) await client.emit(t, { key: id, value: { id } });

    await until(() => seen.length >= 40, 20000);
    await Bun.sleep(500);
    expect(seen.map((s) => s.id).sort()).toEqual([...ids].sort());
    // Both members took part, and a partition belongs to one member.
    expect(new Set(seen.map((s) => s.server)).size).toBe(2);
    const owner = new Map<number, string>();

    for (const s of seen) {
      expect(owner.get(s.partition) ?? s.server).toBe(s.server);
      owner.set(s.partition, s.server);
    }
  }, 60000);

  test('in order within a partition, concurrently across partitions', async () => {
    const t = topic('order');

    await createTopics([t], 2, false);
    const seen: Seen[] = [];
    let active = 0;
    let peak = 0;

    @Controller()
    class Ordered {
      @EventPattern(t)
      async on(data: { id: string }, ctx: KafkaContext) {
        active++;
        peak = Math.max(peak, active);
        await Bun.sleep(Math.random() * 30);
        active--;
        seen.push({ server: 'a', id: data.id, partition: ctx.getPartition() });
      }
    }
    @Module({ controllers: [Ordered] })
    class OrderedModule {}
    const client = kafkaClient({ producerOnlyMode: true });

    for (let i = 0; i < 30; i++)
      for (const p of [0, 1]) await client.emit(t, { partition: p, value: { id: `${p}:${i}` } });

    await startKafka(OrderedModule);
    await until(() => seen.length === 60, 20000);

    for (const p of [0, 1]) {
      const ids = seen.filter((s) => s.partition === p).map((s) => s.id);

      expect(ids).toEqual(Array.from({ length: 30 }, (_, i) => `${p}:${i}`));
    }

    expect(peak).toBe(2);
  }, 60000);

  test('run.partitionsConsumedConcurrently bounds the partitions handled at once', async () => {
    const t = topic('bounded');

    await createTopics([t], 3, false);
    let active = 0;
    let peak = 0;
    let done = 0;

    @Controller()
    class Bounded {
      @EventPattern(t)
      async on() {
        active++;
        peak = Math.max(peak, active);
        await Bun.sleep(20);
        active--;
        done++;
      }
    }
    @Module({ controllers: [Bounded] })
    class BoundedModule {}
    const client = kafkaClient({ producerOnlyMode: true });

    for (let i = 0; i < 5; i++)
      for (const p of [0, 1, 2]) await client.emit(t, { partition: p, value: { i } });

    await startKafka(BoundedModule, {
      run: { partitionsConsumedConcurrently: 1 },
    });
    await until(() => done === 15, 20000);
    expect(peak).toBe(1);
  }, 60000);

  test('commits after the handler: a record in flight at a crash is delivered again', async () => {
    const t = topic('crash');

    await createTopics([t], 1, false);
    const seen: Seen[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let started = false;

    @Controller()
    class Stuck {
      @EventPattern(t)
      async on(data: { id: string }) {
        if (data.id === 'stuck') {
          started = true;
          await gate;
        }

        seen.push({ server: 'a', id: data.id, partition: 0 });
      }
    }
    @Module({ controllers: [Stuck] })
    class StuckModule {}
    const client = kafkaClient({ producerOnlyMode: true });

    await client.emit(t, { id: 'done' });
    await client.emit(t, { id: 'stuck' });
    // drainTimeout 200: close() gives up on the stuck handler, as a crash would.
    const { app } = await startKafka(StuckModule, groupOf(t), 200);

    await until(() => started, 15000);
    await app.close();
    release();
    // The next member of the group gets the uncommitted record, not the committed one.
    const again: Seen[] = [];

    await startKafka(
      eventModule(t, 'b', again, () => 0),
      groupOf(t),
    );
    await until(() => again.length === 1, 15000);
    await Bun.sleep(500);
    expect(again.map((s) => s.id)).toEqual(['stuck']);
  }, 60000);

  test('draining waits for handlers in flight and commits them before leaving', async () => {
    const t = topic('drain');

    await createTopics([t], 1, false);
    const seen: Seen[] = [];
    const { app } = await startKafka(
      eventModule(t, 'a', seen, () => 400),
      groupOf(t),
      5000,
    );
    const client = kafkaClient({ producerOnlyMode: true });

    await client.emit(t, { id: 'slow' });
    await Bun.sleep(250);
    const closing = Date.now();

    await app.close();
    expect(seen.map((s) => s.id)).toEqual(['slow']);
    expect(Date.now() - closing).toBeGreaterThan(50);
    const again: Seen[] = [];

    await startKafka(
      eventModule(t, 'b', again, () => 0),
      groupOf(t),
    );
    await client.emit(t, { id: 'after' });
    await until(() => again.length === 1, 15000);
    await Bun.sleep(500);
    expect(again.map((s) => s.id)).toEqual(['after']);
  }, 60000);

  test.skipIf(!RESTART)(
    'server and client reconnect after a broker restart',
    async () => {
      const t = topic('restart');

      await createTopics([t]);
      @Controller()
      class Echo {
        @MessagePattern(t)
        echo(data: unknown) {
          return data;
        }
      }
      @Module({ controllers: [Echo] })
      class EchoModule {}
      await startKafka(EchoModule);
      const client = kafkaClient({ subscribeToResponseOf: [t] }, 30000);

      expect(await client.send(t, 'before')).toBe('before');
      Bun.spawnSync(['sh', '-c', RESTART!], {
        stdout: 'ignore',
        stderr: 'ignore',
      });
      let reply: unknown;
      const end = Date.now() + 60000;

      while (reply === undefined && Date.now() < end) {
        reply = await client
          .send(t, 'after')
          .toPromise()
          .catch(() => undefined);

        if (reply === undefined) await Bun.sleep(500);
      }

      expect(reply).toBe('after');
    },
    120000,
  );
});
