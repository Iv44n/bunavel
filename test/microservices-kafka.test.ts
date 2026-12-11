/**
 * The Kafka transport against a real broker (TEST_KAFKA_BROKERS): request–reply, streams,
 * errors, events, KafkaContext and the wire format. The other microservices-kafka-*.test.ts
 * files cover clients, delivery, rebalances and retries.
 */
import { afterAll, afterEach, describe, expect, test } from 'bun:test';
import { RpcException } from 'bunavel/microservices';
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
  track,
} from './fixtures/kafka-helpers';
import { kafkaHandlers } from './fixtures/kafka-handlers';

const opened: Array<{ close(): Promise<void> }> = [];
const { HandlersModule, T, reqTopics, seenEvent } = kafkaHandlers('main');

afterEach(async () => {
  for (const o of opened.splice(0).reverse()) await o.close().catch(() => {});

  await closeKafka();
});
afterAll(dropTopics);

describe.skipIf(!KAFKA_BROKERS)('Kafka transport', () => {
  test('request–reply, streams, errors, number replies and events', async () => {
    await createTopics(Object.values(T));
    await startKafka(HandlersModule);
    const client = kafkaClient({ subscribeToResponseOf: reqTopics });

    await client.connect();
    expect(client.connected).toBe(true);
    expect(await client.send(T.sum, [1, 2, 3])).toEqual({ sum: 6 });
    const seen: unknown[] = [];

    for await (const v of client.send(T.count, 3)) seen.push(v);

    expect(seen).toEqual([{ i: 0 }, { i: 1 }, { i: 2 }]);
    const error = await client
      .send(T.fail, null)
      .toPromise()
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(RpcException);
    expect((error as RpcException).getError()).toEqual({ code: 'NOPE' });
    // On the native wire numbers come back as numbers (the 'nest' wire sends their text).
    expect(await client.send(T.num, null)).toBe(42);
    expect(await client.send(T.nothing, null)).toBeNull();
    // Concurrent requests are matched by correlation id.
    const many = await Promise.all(
      Array.from({ length: 20 }, (_, i) => client.send<{ sum: number }>(T.sum, [i, 1]).toPromise()),
    );

    expect(many.map((r) => r.sum)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
    const a = crypto.randomUUID();

    await client.emit(T.ev, { a });
    await until(() => seenEvent({ a }), 10000);
  }, 60000);

  test('KafkaContext: record, key, headers, partition, topic, consumer and producer', async () => {
    await createTopics([T.ctx]);
    await startKafka(HandlersModule);
    const client = kafkaClient();
    const reply = await client.send(T.ctx, {
      key: 'k1',
      value: { hello: 'world' },
      headers: { 'x-tenant': 'acme' },
    });

    expect(reply).toEqual({
      topic: T.ctx,
      partition: 0,
      key: 'k1',
      value: { hello: 'world' },
      tenant: 'acme',
      offset: 'string',
      metadata: 'acme',
      consumer: 'function',
      producer: 'function',
      heartbeat: 'function',
    });
  }, 60000);

  test('a large reply, and a reply topic subscribed on the first send', async () => {
    await createTopics([T.big, T.auto]);
    await startKafka(HandlersModule);
    const client = kafkaClient();

    expect(await client.send(T.auto, null)).toBe('auto');
    const big = await client.send<string>(T.big, 200_000);

    expect(big.length).toBe(200_000);
  }, 60000);

  test('the wire format: headers on requests and replies', async () => {
    await createTopics([T.wire, T.count]);
    const { logs } = await startKafka(HandlersModule);
    const replies = await rawReader(`${T.wire}.reply`);
    const streamed = await rawReader(`${T.count}.reply`);
    const producer = await rawProducer();
    const request = (t: string, id: string, replyTopic: string) =>
      producer.send(t, JSON.stringify({ n: 1 }), {
        kafka_correlationId: id,
        kafka_replyTopic: replyTopic,
        kafka_replyPartition: '0',
      });

    await request(T.wire, 'c-1', `${T.wire}.reply`);
    await producer.send(T.count, '2', {
      kafka_correlationId: 'c-2',
      kafka_replyTopic: `${T.count}.reply`,
      kafka_replyPartition: '0',
    });
    // Not answerable: an invalid reply topic, and one the server itself handles.
    await request(T.wire, 'c-3', 'not a topic!');
    await request(T.wire, 'c-4', T.wire);
    // The count reply topic also holds the first test's replies: only c-2's are ours.
    const ours = () => streamed.filter((r) => r.headers.kafka_correlationId === 'c-2');

    await until(() => replies.length === 1 && ours().length === 3, 15000);
    const c2 = ours();

    expect(replies[0]!.value).toBe('{"echo":{"n":1}}');
    expect(replies[0]!.headers.kafka_correlationId).toBe('c-1');
    expect(replies[0]!.headers['kafka_nest-is-disposed']).toBe('\u0000');
    expect(replies[0]!.headers.kafka_replyTopic).toBeUndefined();
    expect(c2.map((r) => r.value)).toEqual(['{"i":0}', '{"i":1}', null]);
    expect(c2.map((r) => 'kafka_nest-is-disposed' in r.headers)).toEqual([false, false, true]);
    // The record that only completes the stream says it carries no response.
    expect(c2[2]!.headers['kafka_nest-no-response']).toBe('\u0000');
    await until(() => logs.errors.length === 2, 10000);
    expect(logs.errors.map((e) => e.message).join('\n')).toContain('not a valid topic name');
    expect(replies.length).toBe(1);
  }, 60000);

  test('a request record on an event topic is an event; error replies carry kafka_nest-err', async () => {
    await createTopics([T.ev, T.fail]);
    await startKafka(HandlersModule);
    const replies = await rawReader(`${T.fail}.reply`);
    const producer = await rawProducer();
    const via = crypto.randomUUID();

    await producer.send(T.ev, JSON.stringify({ via }), {
      kafka_correlationId: 'e-1',
      kafka_replyTopic: `${T.ev}.reply`,
    });
    await producer.send(T.fail, 'null', {
      kafka_correlationId: 'f-1',
      kafka_replyTopic: `${T.fail}.reply`,
      kafka_replyPartition: '0',
    });
    const f1 = () => replies.find((r) => r.headers.kafka_correlationId === 'f-1');

    await until(() => seenEvent({ via }) && !!f1(), 15000);
    expect(f1()!.headers['kafka_nest-err']).toBe('{"code":"NOPE"}');
    expect(f1()!.headers['kafka_nest-is-disposed']).toBe('\u0000');
  }, 60000);

  test('the transport is created from Transport.KAFKA, and closes cleanly', async () => {
    const { app } = await startKafka(HandlersModule);
    const client = track(kafkaClient({ producerOnlyMode: true }));

    await client.connect();
    await client.close();
    expect(client.connected).toBe(false);
    await app.close();
  }, 30000);
});
