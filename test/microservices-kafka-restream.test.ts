/**
 * The Kafka server opening its consumer stream again (after a stream error, or to read again
 * what a stuck partition dropped) against a real broker (TEST_KAFKA_BROKERS): a partition
 * that has committed nothing yet goes on where it was, not at the log end, also after a
 * rebalance with records still in the stream's buffer.
 */
import { afterAll, afterEach, describe, expect, test } from 'bun:test';
import { Controller, Module } from 'bunavel';
import { EventPattern } from 'bunavel/microservices';
import { until } from './fixtures/microservices-helpers';
import { reopenAfterRebalance } from './fixtures/kafka-pin';
import {
  KAFKA_BROKERS,
  closeKafka,
  createTopics,
  dropTopics,
  rawProducer,
  startKafka,
  topic,
} from './fixtures/kafka-helpers';

afterEach(closeKafka);
afterAll(dropTopics);

describe.skipIf(!KAFKA_BROKERS)('Kafka stream reopened', () => {
  test('records of a partition with no commit yet are not skipped', async () => {
    const t = topic('reopen');

    await createTopics([t], 2, false);
    const ok = new Set<string>();
    const tries = new Map<string, number>();

    @Controller()
    class Events {
      @EventPattern(t)
      async on(data: { id: string; hold?: number }) {
        const n = (tries.get(data.id) ?? 0) + 1;

        tries.set(data.id, n);

        if (data.hold) await Bun.sleep(data.hold);

        if (data.id === 'poison' && n <= 4) throw new Error('poison');

        ok.add(data.id);
      }
    }
    @Module({ controllers: [Events] })
    class EventsModule {}
    // Reading from the log end (no fromBeginning), and a small buffer: the stuck partition
    // drops records, and reading them again opens a new stream.
    await startKafka(EventsModule, {
      client: { retry: { initialRetryTime: 100, maxRetryTime: 300 } },
      subscribe: { fromBeginning: false },
      maxBufferedMessages: 10,
    });
    await Bun.sleep(1500);
    const producer = await rawProducer();
    const p0 = Array.from({ length: 100 }, (_, i) => `a${i}`);
    const p1 = Array.from({ length: 100 }, (_, i) => `b${i}`);

    await producer.batch(t, [
      { value: { id: 'poison' }, partition: 0 },
      ...p0.map((id) => ({ value: { id }, partition: 0 })),
    ]);
    await Bun.sleep(150);
    // Partition 1's first record holds it for 4 s: nothing of it is committed when the
    // stream is opened again.
    await producer.batch(t, [
      { value: { id: 'slow', hold: 4000 }, partition: 1 },
      ...p1.map((id) => ({ value: { id }, partition: 1 })),
    ]);
    const want = ['poison', 'slow', ...p0, ...p1];

    await until(() => want.every((id) => ok.has(id)), 30000);
    expect(want.filter((id) => !ok.has(id))).toEqual([]);
  }, 60000);

  test('after a rebalance, a stream error loses none of the records still buffered', async () => {
    expect(await reopenAfterRebalance(true, 'error')).toEqual([]);
  }, 90000);

  test('after a rebalance, a refetch loses none of the records still buffered', async () => {
    expect(await reopenAfterRebalance(false, 'refetch')).toEqual([]);
  }, 90000);

  test('two reopen triggers close together open one stream', async () => {
    const t = topic('twice');

    await createTopics([t], 2, false);
    const { app } = await startKafka(quietModule(t));
    const server = app.transport as unknown as Reopening;
    const opened: ConsumerStream[] = [server.stream];
    const consume = server.consumer.consume.bind(server.consumer);

    server.consumer.consume = async (o) => {
      const stream = await consume(o);

      opened.push(stream);

      return stream;
    };

    // A refetch, then a stream error before the first reopen is done.
    server.restream();
    server.restream();
    await until(() => opened.length > 1, 10000);
    await Bun.sleep(1500);
    expect(opened.length).toBe(2);
    expect(opened.filter((s) => !s.destroyed && !s.closed)).toEqual([server.stream]);
  }, 30000);

  test('close() during a reopen that waits on the broker returns at once', async () => {
    const t = topic('stuck');

    await createTopics([t], 2, false);
    const { app } = await startKafka(quietModule(t));
    const server = app.transport as unknown as Reopening;
    // As when the broker is down: saving the positions never answers.
    let asked = false;

    server.consumer.listCommittedOffsets = () => {
      asked = true;

      return new Promise(() => {});
    };

    server.restream();
    await until(() => asked, 5000);
    const started = Date.now();

    await app.close();
    expect(Date.now() - started).toBeLessThan(2000);
  }, 30000);
});

interface ConsumerStream {
  destroyed: boolean;
  closed: boolean;
  destroy(error: Error): void;
}
interface Reopening {
  stream: ConsumerStream;
  consumer: {
    consume(o: object): Promise<ConsumerStream>;
    listCommittedOffsets(o: object): Promise<unknown>;
  };
  restream(): void;
}

function quietModule(t: string) {
  @Controller()
  class Quiet {
    @EventPattern(t)
    on() {}
  }
  @Module({ controllers: [Quiet] })
  class QuietModule {}

  return QuietModule;
}
