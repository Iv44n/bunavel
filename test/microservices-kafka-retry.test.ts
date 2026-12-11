/**
 * Failures on the Kafka server against a real broker (TEST_KAFKA_BROKERS): events delivered
 * again until they succeed, retry warnings, run.maxRetries (skip or dead-letter topic), one
 * failing record not holding up other partitions, and a broker unreachable at startup.
 * The reply-publish test runs without a broker.
 */
import { afterAll, afterEach, describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { Bunavel, Controller, Module } from 'bunavel';
import { EventPattern, RpcConnectionError, Transport } from 'bunavel/microservices';
import { until } from './fixtures/microservices-helpers';
import {
  KAFKA_BROKERS,
  closeKafka,
  createTopics,
  dropTopics,
  kafkaClient,
  rawProducer,
  rawReader,
  startKafka,
  topic,
} from './fixtures/kafka-helpers';
import { kafkaHandlers } from './fixtures/kafka-handlers';
import { KafkaParser } from '../packages/microservices/src/transports/kafka/kafka-parser';
import { KafkaRecordHandler } from '../packages/microservices/src/transports/kafka/kafka-record-handler';
import { ReplyWindow } from '../packages/microservices/src/transports/kafka/kafka-reply-window';
import { jsonCodec } from '../packages/microservices/src/wire/json-codec';
import {
  earliest,
  pinPositions,
} from '../packages/microservices/src/transports/kafka/kafka-positions';
import { PartitionQueues } from '../packages/microservices/src/transports/kafka/kafka-partitions';
import { CommitQueue } from '../packages/microservices/src/transports/kafka/kafka-commit';
import type { Delivery } from '../packages/microservices/src/transports/kafka/kafka-partitions';
import type { MessageDispatcher } from '../packages/microservices/src/interfaces/transport.interface';

const { HandlersModule, T, attempts, events } = kafkaHandlers('retry');

afterEach(closeKafka);
afterAll(dropTopics);

const fast = { client: { retry: { initialRetryTime: 50, maxRetryTime: 200 } } };

/** A module whose event handler on `name` always throws for `bad` values. */
function failingModule(name: string, handled: string[], tries: Map<string, number>) {
  @Controller()
  class Failing {
    @EventPattern(name)
    on(data: { id: string; bad?: boolean }) {
      tries.set(data.id, (tries.get(data.id) ?? 0) + 1);

      if (data.bad) throw new Error(`poison ${data.id}`);

      handled.push(data.id);
    }
  }
  @Module({ controllers: [Failing] })
  class FailingModule {}

  return FailingModule;
}

describe.skipIf(!KAFKA_BROKERS)('Kafka retries', () => {
  test('a failed event is delivered again until it succeeds; KafkaRetriableException too', async () => {
    await createTopics([T.evFail, T.evRetry]);
    const { logs } = await startKafka(HandlersModule, fast);
    const client = kafkaClient();

    await client.emit(T.evFail, { id: 'a' });
    await client.emit(T.evRetry, { id: 'b' });
    await until(
      () =>
        events.some((e) => Array.isArray(e) && e[1] === 'a') &&
        events.some((e) => Array.isArray(e) && e[1] === 'b'),
      15000,
    );
    expect(attempts['evFail:a']).toBe(3);
    expect(attempts['evRetry:b']).toBe(2);
    // Each retry is a warning naming the record and the attempt.
    const retries = logs.warnings.filter((w) => w.includes(`topic "${T.evFail}"`));

    expect(retries.length).toBe(2);
    expect(retries[0]).toMatch(
      /partition 0, offset \d+, attempt 1\), running it again in \d+ms: flaky/,
    );
  }, 60000);

  test('KafkaRetriableException before the first value: no error reply, the redelivery answers', async () => {
    await createTopics([T.retry]);
    await startKafka(HandlersModule, fast);
    const replies = await rawReader(`${T.retry}.reply`);
    const client = kafkaClient();

    expect(await client.send(T.retry, { id: 'r1' })).toBe('ok after 2');
    await until(() => replies.length === 1, 5000);
    await Bun.sleep(300);
    // Only the answer was replied: no error record for the first attempt.
    expect(replies.length).toBe(1);
    expect(replies[0]!.headers['kafka_nest-err']).toBeUndefined();
  }, 60000);

  test('run.maxRetries: the event is logged and skipped, the next one handled', async () => {
    const t = topic('skip');

    await createTopics([t], 1, false);
    const handled: string[] = [];
    const tries = new Map<string, number>();
    const { logs } = await startKafka(failingModule(t, handled, tries), {
      ...fast,
      run: { maxRetries: 2 },
    });
    const producer = await rawProducer();

    await producer.batch(t, [
      { value: { id: 'bad', bad: true }, partition: 0 },
      { value: { id: 'next' }, partition: 0 },
    ]);
    await until(() => handled.includes('next'), 15000);
    expect(tries.get('bad')).toBe(3);
    expect(logs.warnings.filter((w) => w.includes('running it again')).length).toBe(2);
    expect(logs.errors.map((e) => e.message)).toContainEqual(
      expect.stringMatching(
        /gave up after 3 attempts \(topic ".*skip", partition 0, offset 0\), skipped: poison bad/,
      ),
    );
  }, 60000);

  test('run.deadLetterTopic: the given-up event goes there with its headers and the error', async () => {
    const t = topic('dl');
    const dlt = topic('dl-dead');

    await createTopics([t, dlt], 1, false);
    const handled: string[] = [];
    const { logs } = await startKafka(failingModule(t, handled, new Map()), {
      ...fast,
      run: { maxRetries: 1, deadLetterTopic: dlt },
    });
    const dead = await rawReader(dlt);
    const producer = await rawProducer();

    await producer.send(
      t,
      JSON.stringify({ id: 'd1', bad: true }),
      { 'x-tenant': 'acme' },
      { key: 'k1' },
    );
    await until(() => dead.length === 1, 15000);
    const record = dead[0]!;

    expect(JSON.parse(record.value!)).toEqual({ id: 'd1', bad: true });
    expect(record.headers['x-tenant']).toBe('acme');
    expect(record.headers['kafka_dlt-original-topic']).toBe(t);
    expect(record.headers['kafka_dlt-original-partition']).toBe('0');
    expect(record.headers['kafka_dlt-original-offset']).toBe('0');
    expect(record.headers['kafka_dlt-attempts']).toBe('2');
    expect(record.headers['kafka_dlt-error']).toContain('poison d1');
    expect(logs.errors.map((e) => e.message)).toContainEqual(
      expect.stringContaining(`sent to ${dlt}`),
    );
  }, 60000);

  test('an event that keeps failing holds up its own partition only', async () => {
    const t = topic('poison');

    await createTopics([t], 2, false);
    const handled: string[] = [];
    const tries = new Map<string, number>();

    await startKafka(failingModule(t, handled, tries), {
      ...fast,
      maxBufferedMessages: 16,
      run: { partitionsConsumedConcurrently: 1 },
    });
    const producer = await rawProducer();

    await producer.batch(t, [{ value: { id: 'p0', bad: true }, partition: 0 }]);
    await until(() => (tries.get('p0') ?? 0) >= 2, 10000);
    const others = Array.from({ length: 150 }, (_, i) => `q${i}`);

    await producer.batch(
      t,
      others.map((id) => ({ value: { id }, partition: 1 })),
    );
    // Partition 0 is in backoff: neither its slot nor its records stop partition 1.
    await until(() => others.every((id) => handled.includes(id)), 30000);
    expect(others.filter((id) => !handled.includes(id))).toEqual([]);
    expect(handled).not.toContain('p0');
  }, 60000);
});

describe('Kafka startup without a broker', () => {
  test('close() during startup returns at once, and the process exits', async () => {
    const started = Date.now();
    const child = Bun.spawn(['bun', join(import.meta.dir, 'fixtures/kafka-unreachable.ts')], {
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const timer = setTimeout(() => child.kill(), 15000);
    const code = await child.exited;

    clearTimeout(timer);
    const out = await new Response(child.stdout).text();

    expect(code).toBe(0);
    const result = JSON.parse(out.trim().split('\n').pop()!) as {
      closeMs: number;
      listen: string;
    };

    expect(result.closeMs).toBeLessThan(1000);
    expect(result.listen).toBe('rejected: The Kafka server closed before it connected');
    expect(Date.now() - started).toBeLessThan(10000);
  }, 20000);

  test('startupTimeout rejects listen() once it runs out', async () => {
    @Module({})
    class Empty {}
    const app = await Bunavel.createMicroservice(Empty, {
      transport: Transport.KAFKA,
      options: {
        client: { brokers: ['127.0.0.1:1'], retry: { initialRetryTime: 50 } },
        startupTimeout: 600,
      },
    });
    const warnings: string[] = [];

    app.logger = { error() {}, warn: (m) => warnings.push(m) };
    const started = Date.now();
    const error = await app.listen().catch((e: unknown) => e);

    expect(error).toBeInstanceOf(RpcConnectionError);
    expect(String((error as Error).message)).toContain('startupTimeout');
    expect(Date.now() - started).toBeLessThan(3000);
    expect(warnings[0]).toMatch(/no broker answered \(attempt 1\)/);
    await app.close();
  }, 10000);
});

describe('Kafka reply publishing', () => {
  /** A handler whose dispatcher replies 'ok' and settles; the producer fails `failures` times. */
  function replying(repliesInFlight: number, failures: number) {
    const committed: bigint[] = [];
    const warnings: string[] = [];
    let sends = 0;
    const dispatcher: MessageDispatcher = {
      dispatch(_packet, _context, reply, settle) {
        void (async () => {
          await Promise.resolve(reply({ response: 'ok', isDisposed: true } as never)).catch(
            () => {},
          );
          settle?.({ failed: false } as never);
        })();
      },
      hasMessageHandler: () => true,
    };
    const logger = {
      error: (m: string) => warnings.push(`E ${m}`),
      warn: (m: string) => warnings.push(m),
    };
    const handler = new KafkaRecordHandler({
      dispatcher,
      parser: new KafkaParser(),
      logger,
      routes: new Set(['req']),
      autoCommit: true,
      retryInitial: 10,
      retryMax: 10,
      maxRetries: undefined,
      deadLetterTopic: undefined,
      consumer: () => ({}) as never,
      producer: () =>
        ({
          send: () =>
            ++sends <= failures ? Promise.reject(new Error('broker gone')) : Promise.resolve(),
        }) as never,
      commit: async (delivery) => void committed.push(delivery.message.offset),
      window: new ReplyWindow({
        size: repliesInFlight,
        retryInitial: 10,
        retryMax: 10,
        maxRetries: undefined,
        warn: logger.warn,
        error: logger.error,
        live: () => true,
      }),
      repliesInFlight,
    });
    const headers = new Map([
      ['kafka_correlationId', '1'],
      ['kafka_replyTopic', 'req.reply'],
    ]);
    const handle = (offset: bigint) =>
      handler.handle({
        message: {
          topic: 'req',
          partition: 0,
          offset,
          timestamp: 0n,
          key: null,
          value: Buffer.from('"hi"'),
          headerEntries: [...headers].map(([k, v]) => [Buffer.from(k), Buffer.from(v)]),
        } as never,
        attempt: 1,
        owned: () => true,
      });

    return { handle, committed, warnings, sends: () => sends };
  }

  test('with repliesInFlight 1, a request whose reply could not be published runs again', async () => {
    const { handle, committed, warnings } = replying(1, 1);

    expect(await handle(0n)).toBe('retry');
    expect(committed).toEqual([]);
    expect(warnings[0]).toContain('a reply could not be published');
  });

  test('a reply that fails is published again; nothing after it is committed before it lands', async () => {
    const { handle, committed, warnings, sends } = replying(64, 2);

    // Both records return at once: their replies are on their way.
    expect(await handle(0n)).toBe('done');
    expect(await handle(1n)).toBe('done');
    expect(committed).toEqual([]);
    await until(() => committed.length === 2, 2000);
    // In offset order, once the first reply landed on its third try.
    expect(committed).toEqual([0n, 1n]);
    expect(sends()).toBe(4);
    expect(warnings[0]).toContain('publishing it again');
  });

  /** A delivery of partition 0 at `offset`, owned while `owned()` says so. */
  const at = (offset: number, owned = () => true): Delivery => ({
    message: { topic: 'req', partition: 0, offset: BigInt(offset) } as never,
    attempt: 1,
    owned,
  });
  const window = (options: Partial<ConstructorParameters<typeof ReplyWindow>[0]> = {}) =>
    new ReplyWindow({
      size: 64,
      retryInitial: 10,
      retryMax: 10,
      maxRetries: undefined,
      warn: () => {},
      error: () => {},
      live: () => true,
      ...options,
    });

  test('commits of records done in turn are folded together, not waited for one by one', async () => {
    const committed: bigint[] = [];
    const queue = new CommitQueue(async (delivery) => {
      // A broker round trip.
      await Bun.sleep(2);
      committed.push(delivery.message.offset);
    });
    const replies = window();
    const began = performance.now();

    for (let i = 0; i < 1000; i++) {
      const d = at(i);

      await replies.take(
        d,
        () => Promise.resolve(),
        () => queue.commit(d),
      );
    }

    await replies.settled();
    // One round trip per record would be 2 s and more.
    expect(performance.now() - began).toBeLessThan(1000);
    expect(committed.length).toBeLessThan(100);
    expect(committed.at(-1)).toBe(999n);
    expect(committed).toEqual([...committed].sort((a, b) => (a < b ? -1 : 1)));
  });

  test('records held behind a reply on its way past maxPending wait for room', async () => {
    const committed: bigint[] = [];
    const replies = window({ maxPending: 8 });
    const slow = Promise.withResolvers<void>();

    await replies.take(
      at(0),
      () => slow.promise,
      async () => void committed.push(0n),
    );
    let taken = 1;
    let blocked: Promise<void> | undefined;

    for (let i = 1; i < 20; i++) {
      const d = at(i);
      const taking = replies.take(d, undefined, async () => void committed.push(d.message.offset));
      const free = await Promise.race([taking.then(() => true), Bun.sleep(20).then(() => false)]);

      if (!free) {
        blocked = taking;
        break;
      }

      taken++;
    }

    expect(taken).toBe(8);
    expect(committed).toEqual([]);
    slow.resolve();
    await blocked;
    await replies.settled();
    expect(committed).toEqual([...Array(9).keys()].map(BigInt));
  });

  test('a reply given up on in a lost ownership leaves the regained partition committing', async () => {
    const committed: bigint[] = [];
    let epoch = 1;
    const ownedIn = (e: number) => () => epoch === e;
    const replies = window({ retryInitial: 100, retryMax: 100 });

    // Its reply fails and waits out a backoff...
    await replies.take(
      at(0, ownedIn(1)),
      () => Promise.reject(new Error('broker gone')),
      async () => void committed.push(0n),
    );
    // ...while the partition is lost and assigned back.
    epoch = 2;
    const next = at(1, ownedIn(2));

    await replies.take(next, undefined, async () => void committed.push(1n));
    await until(() => committed.length === 1, 1000);
    // The old reply is given up on; later records still commit.
    await Bun.sleep(150);
    await replies.take(at(2, ownedIn(2)), undefined, async () => void committed.push(2n));
    await replies.settled();
    expect(committed).toEqual([1n, 2n]);
  });

  test('a request of another codec is answered with the reason, then committed', async () => {
    const committed: bigint[] = [];
    const sent: Array<{ topic: string; headers: Map<Buffer, Buffer> }> = [];
    const dispatched: unknown[] = [];
    const handler = new KafkaRecordHandler({
      dispatcher: { dispatch: (p) => void dispatched.push(p), hasMessageHandler: () => true },
      parser: new KafkaParser(undefined, { wire: 'native', codec: jsonCodec }),
      logger: { error: () => {}, warn: () => {} },
      routes: new Set(['req']),
      autoCommit: true,
      retryInitial: 10,
      retryMax: 10,
      maxRetries: undefined,
      deadLetterTopic: undefined,
      consumer: () => ({}) as never,
      producer: () =>
        ({
          send: async ({ messages }: { messages: Array<(typeof sent)[number]> }) =>
            void sent.push(...messages),
        }) as never,
      commit: async (delivery) => void committed.push(delivery.message.offset),
      window: window(),
      repliesInFlight: 64,
    });
    const headers: Array<[string, string]> = [
      ['kafka_correlationId', 'c1'],
      ['kafka_replyTopic', 'req.reply'],
      ['bv-wire', '1'],
      ['content-type', 'application/x-other'],
    ];
    const outcome = await handler.handle({
      message: {
        topic: 'req',
        partition: 0,
        offset: 7n,
        timestamp: 0n,
        key: null,
        value: Buffer.from([0xb1, 0x00]),
        headerEntries: headers.map(([k, v]) => [Buffer.from(k), Buffer.from(v)]),
      } as never,
      attempt: 1,
      owned: () => true,
    });

    expect(outcome).toBe('done');
    expect(dispatched).toEqual([]);
    expect(sent.map((m) => m.topic)).toEqual(['req.reply']);
    const replyHeaders = Object.fromEntries(
      [...sent[0]!.headers].map(([k, v]) => [k.toString(), v.toString()]),
    );

    expect(replyHeaders['kafka_correlationId']).toBe('c1');
    expect(replyHeaders['kafka_nest-err']).toContain(
      'KAFKA: a message encoded as "application/x-other"',
    );
    await until(() => committed.length === 1, 1000);
    expect(committed).toEqual([7n]);
  });

  test("a lost ownership's higher offset doesn't hold back a commit of the regained partition", async () => {
    const committed: bigint[] = [];
    const queue = new CommitQueue(async (delivery) => {
      await Bun.sleep(5);

      // As commitRecord: a record no longer owned is left uncommitted.
      if (delivery.owned()) committed.push(delivery.message.offset);
    });
    let epoch = 1;
    const ownedIn = (e: number) => () => epoch === e;
    const first = queue.commit(at(50, ownedIn(1)));
    // Waiting behind it: offset 120 of the first ownership...
    const lost = queue.commit(at(120, ownedIn(1)));

    // ...which is lost; the partition, regained, reads from 101 again.
    epoch = 2;
    const regained = queue.commit(at(101, ownedIn(2)));

    await Promise.all([first, lost, regained]);
    // 50 (running when the partition was lost) and 120 aren't committed; 101 is.
    expect(committed).toEqual([101n]);
  });

  test('a restream pins no position past a record whose reply is still on its way', async () => {
    const replies = window();
    const slow = Promise.withResolvers<void>();

    await replies.take(
      at(5),
      () => slow.promise,
      async () => {},
    );

    for (let i = 6; i < 10; i++) await replies.take(at(i), undefined, async () => {});

    const key = PartitionQueues.key('req', 0);
    // The queues are done with 0..9, so they would start again at 10.
    const positions = earliest(new Map([[key, 10n]]), replies.held());
    const commits: unknown[] = [];

    await pinPositions(
      {
        assignments: [{ topic: 'req', partitions: [0] }],
        listCommittedOffsets: async () => new Map(),
        commit: async ({ offsets }: { offsets: unknown[] }) => void commits.push(...offsets),
      } as never,
      positions,
      undefined,
    );
    expect(commits).toEqual([{ topic: 'req', partition: 0, offset: 5n, leaderEpoch: -1 }]);
    slow.resolve();
    await replies.settled();
    expect(replies.held().size).toBe(0);
  });

  test('closing gives up on a failing reply at once, its backoff cut short', async () => {
    const committed: bigint[] = [];
    const replies = window({ retryInitial: 10_000, retryMax: 10_000 });

    await replies.take(
      at(3),
      () => Promise.reject(new Error('broker gone')),
      async () => void committed.push(3n),
    );
    await Bun.sleep(20);
    const began = performance.now();

    replies.close();
    await replies.settled();
    expect(performance.now() - began).toBeLessThan(200);
    // Left uncommitted: delivered again.
    expect(committed).toEqual([]);
  });
});
