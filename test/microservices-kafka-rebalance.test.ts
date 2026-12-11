/**
 * The Kafka server across rebalances against a real broker (TEST_KAFKA_BROKERS): members
 * joining and leaving while handlers run, fetched records of a partition that moved away,
 * and churn with failing handlers, all without losing a record.
 */
import { afterAll, afterEach, describe, expect, test } from 'bun:test';
import { Controller, Module } from 'bunavel';
import { EventPattern, KafkaRetriableException } from 'bunavel/microservices';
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
  rawProducer,
  startKafka,
  topic,
} from './fixtures/kafka-helpers';

afterEach(closeKafka);
afterAll(dropTopics);

describe.skipIf(!KAFKA_BROKERS)('Kafka rebalances', () => {
  test('a rebalance while handlers run loses nothing (at least once)', async () => {
    const t = topic('rebalance');

    await createTopics([t], 4, false);
    const seen: Seen[] = [];

    await startKafka(
      eventModule(t, 'a', seen, () => 30),
      groupOf(t),
    );
    const client = kafkaClient({ producerOnlyMode: true });
    const ids = Array.from({ length: 80 }, (_, i) => `r${i}`);

    for (const id of ids.slice(0, 40)) await client.emit(t, { key: id, value: { id } });

    await until(() => seen.length >= 5, 15000);
    // A second member joins while the first is busy.
    await startKafka(
      eventModule(t, 'b', seen, () => 30),
      groupOf(t),
    );

    for (const id of ids.slice(40)) await client.emit(t, { key: id, value: { id } });

    await until(() => ids.every((id) => seen.some((s) => s.id === id)), 30000);
    expect(new Set(seen.map((s) => s.server)).size).toBe(2);
    // Redeliveries are of records not yet committed when the partition moved: few of them.
    expect(seen.length).toBeLessThan(80 + 40);
  }, 90000);

  test('records fetched before a rebalance are dropped only for partitions that moved', async () => {
    // A backlog and a slow member: records it fetched wait in its buffer while its partition
    // moves to a member that joined, then back when that member leaves.
    const t = topic('stale');
    const per = 300;

    await createTopics([t], 2, false);
    const producer = await rawProducer();

    for (const p of [0, 1])
      await producer.batch(
        t,
        Array.from({ length: per }, (_, i) => ({
          value: { id: `${p}:${i}` },
          partition: p,
        })),
      );

    const seen: Seen[] = [];
    // A small buffer keeps the stream paused with fetched records waiting in it.
    const options = { ...groupOf(t), maxBufferedMessages: 8 };

    await startKafka(
      eventModule(t, 'a', seen, () => 20),
      options,
    );
    await until(() => seen.length >= 20, 20000);
    const b = await startKafka(
      eventModule(t, 'b', seen, () => 1500),
      options,
      100,
    );

    await Bun.sleep(2500);
    await b.app.close();
    const all = [0, 1].flatMap((p) => Array.from({ length: per }, (_, i) => `${p}:${i}`));
    const handled = () => new Set(seen.map((s) => s.id));

    await until(() => handled().size >= all.length, 100000);
    expect(all.filter((id) => !handled().has(id))).toEqual([]);
  }, 150000);

  test('members joining and leaving while handlers fail and retry lose nothing', async () => {
    const t = topic('churn');
    const parts = 6;
    const n = 600;

    await createTopics([t], parts, false);
    const ok = new Set<string>();
    const attempts = new Map<string, number>();

    function churnModule() {
      @Controller()
      class Churn {
        @EventPattern(t)
        async on(data: { id: string; n: number }) {
          await Bun.sleep(5 + (data.n % 5) * 8);
          const tries = (attempts.get(data.id) ?? 0) + 1;

          attempts.set(data.id, tries);

          if (data.n % 7 === 0 && tries <= 2) throw new Error('transient');

          if (data.n % 11 === 0 && tries <= 1) throw new KafkaRetriableException('again');

          ok.add(data.id);
        }
      }
      @Module({ controllers: [Churn] })
      class ChurnModule {}

      return ChurnModule;
    }

    const options = {
      ...groupOf(t),
      client: { retry: { initialRetryTime: 100, maxRetryTime: 400 } },
      maxBufferedMessages: 8,
    };
    const start = () => startKafka(churnModule(), options, 3000);
    const producer = await rawProducer();
    const producing = (async () => {
      for (let i = 0; i < n; i += 10) {
        const batch = Array.from({ length: 10 }, (_, j) => ({
          value: { id: `m${i + j}`, n: i + j },
          partition: (i + j) % parts,
        }));

        // A broker restarted by an earlier test may still be moving leaders: send again.
        for (let tries = 1; ; tries++) {
          const sent = await producer.batch(t, batch).then(
            () => true,
            (error: unknown) => {
              if (tries >= 10) throw error;

              return false;
            },
          );

          if (sent) break;

          await Bun.sleep(300);
        }

        await Bun.sleep(40);
      }
    })();
    const a = await start();

    await Bun.sleep(1500);
    const b = await start();

    await Bun.sleep(1500);
    const c = await start();

    await Bun.sleep(1200);
    await b.app.close();
    await Bun.sleep(1200);
    await start();
    await Bun.sleep(1200);
    await a.app.close();
    await Bun.sleep(1000);
    await start();
    await Bun.sleep(800);
    await c.app.close();
    await producing;
    await until(() => ok.size >= n, 60000);
    const all = Array.from({ length: n }, (_, i) => `m${i}`);

    expect(all.filter((id) => !ok.has(id))).toEqual([]);
  }, 150000);
});
