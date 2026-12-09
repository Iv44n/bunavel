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
});
