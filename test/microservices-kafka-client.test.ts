/**
 * The Kafka client against a real broker (TEST_KAFKA_BROKERS): timeouts, producerOnlyMode, an
 * unreachable broker, health and outbox, clients sharing a group (reply partitions that stay
 * put across rebalances), and the reply-partition assigner itself.
 */
import { afterAll, afterEach, describe, expect, test } from 'bun:test';
import { SQL } from 'bun';
import { Bunavel, Controller, Module, type Application } from 'bunavel';
import { HealthCheckService, HealthModule, microserviceCheck } from 'bunavel/health';
import {
  ClientsModule,
  MessagePattern,
  RpcConnectionError,
  RpcTimeoutError,
  Transport,
} from 'bunavel/microservices';
import { Outbox, OutboxModule, OutboxRelay, microservicePublisher } from 'bunavel/outbox';
import { until } from './fixtures/microservices-helpers';
import {
  KAFKA_BROKERS,
  brokers,
  closeKafka,
  createTopics,
  dropTopics,
  kafkaClient,
  kafkaOptions,
  startKafka,
  topic,
} from './fixtures/kafka-helpers';
import { kafkaHandlers } from './fixtures/kafka-handlers';
import {
  encodeReplyPartitions,
  lowestPartitions,
  replyPartitionAssigner,
} from '../packages/microservices/src/transports/kafka/kafka-reply-partitions';

const opened: Array<{ close(): Promise<void> }> = [];
const { HandlersModule, T, seenEvent } = kafkaHandlers('client');

afterEach(async () => {
  for (const o of opened.splice(0).reverse()) await o.close().catch(() => {});

  await closeKafka();
});
afterAll(dropTopics);

describe.skipIf(!KAFKA_BROKERS)('Kafka client', () => {
  test('timeouts, producerOnlyMode and an unreachable broker', async () => {
    await createTopics([T.slow, T.ev]);
    await startKafka(HandlersModule);
    const client = kafkaClient({}, 500);

    await client.connect();
    const timedOut = await client
      .send(T.slow, 3000)
      .toPromise()
      .catch((e: unknown) => e);

    expect(timedOut).toBeInstanceOf(RpcTimeoutError);

    const producerOnly = kafkaClient({ producerOnlyMode: true });
    const refused = await producerOnly
      .send(T.slow, 1)
      .toPromise()
      .catch((e: unknown) => e);

    expect(String((refused as Error).message)).toContain(
      `did not subscribe to the corresponding reply topic (${T.slow}.reply)`,
    );
    const marker = crypto.randomUUID();

    await producerOnly.emit(T.ev, { marker });
    await until(() => seenEvent({ marker }), 10000);

    const gone = kafkaClient({
      client: {
        brokers: ['127.0.0.1:1'],
        retry: { retries: 0 },
        connectionTimeout: 500,
      },
    });
    const started = Date.now();
    const error = await gone.connect().catch((e: unknown) => e);

    expect(error).toBeInstanceOf(RpcConnectionError);
    expect(Date.now() - started).toBeLessThan(5000);
  }, 60000);

  test('microserviceCheck: up through a client or inline, down when unreachable', async () => {
    await createTopics([T.sum]);
    await startKafka(HandlersModule);
    const options = kafkaOptions({ producerOnlyMode: true });

    @Module({
      imports: [
        ClientsModule.register([{ name: 'MATH', transport: Transport.KAFKA, options }]),
        HealthModule.forRoot({ path: null, logger: false, details: true }),
      ],
    })
    class AppModule {}
    const app: Application = await Bunavel.create(AppModule);

    opened.push(app);
    await app.init();
    const result = await app.get(HealthCheckService).check([
      microserviceCheck({ client: 'MATH' }),
      microserviceCheck({
        transport: Transport.KAFKA,
        options: { client: { brokers: brokers() } },
      }),
      microserviceCheck({
        name: 'gone',
        transport: Transport.KAFKA,
        options: {
          client: { brokers: ['127.0.0.1:1'], retry: { retries: 0 } },
        },
      }),
    ]);

    expect(Object.keys(result.info ?? {}).sort()).toEqual(['microservice', 'microservice:MATH']);
    expect(Object.keys(result.error ?? {})).toEqual(['gone']);
  }, 60000);

  test('microservicePublisher emits outbox messages over Kafka', async () => {
    await createTopics([T.ev]);
    await startKafka(HandlersModule);
    const sql = new SQL(':memory:');

    opened.push(sql);
    @Module({
      imports: [
        ClientsModule.register([
          {
            name: 'MATH',
            transport: Transport.KAFKA,
            options: kafkaOptions({ producerOnlyMode: true }),
          },
        ]),
        OutboxModule.forRoot({
          sql,
          logger: { debug() {}, warn() {}, error() {} },
          relay: { enabled: false },
          publishers: { math: microservicePublisher({ client: 'MATH' }) },
        }),
      ],
    })
    class AppModule {}
    const app: Application = await Bunavel.create(AppModule);

    opened.push(app);
    await app.init();
    const outbox = app.get(Outbox);
    const id = crypto.randomUUID();

    await outbox.transaction((tx) => outbox.add(tx, { topic: T.ev, payload: { id } }));
    expect((await app.get(OutboxRelay).runOnce()).published).toBe(1);
    await until(() => seenEvent({ id }), 10000);
  }, 60000);

  test('two clients in one group each get their replies on a partition of their own', async () => {
    const t = topic('rpc2');

    await createTopics([t], 2);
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
    const group = {
      consumer: { groupId: `${t}-clients` },
      subscribeToResponseOf: [t],
    };
    const a = kafkaClient(group);
    const b = kafkaClient(group);

    await a.connect();
    await b.connect();
    // A request sent just before the rebalance reaches this member may lose its partition and
    // fail with RpcConnectionError: sent again, it uses the new assignment.
    const send = (c: typeof a, data: string) =>
      c
        .send(t, data)
        .toPromise()
        .catch((e: unknown) => {
          if (!(e instanceof RpcConnectionError)) throw e;

          return c.send(t, data).toPromise();
        });
    const results = await Promise.all([send(a, 'from-a'), send(b, 'from-b')]);

    expect(results).toEqual(['from-a', 'from-b']);
  }, 60000);

  test("a client joining the group doesn't fail the requests another member is waiting on", async () => {
    const t = topic('join');

    await createTopics([t], 4);
    @Controller()
    class Slow {
      @MessagePattern(t)
      async slow(i: number) {
        await Bun.sleep(1500);

        return i;
      }
    }
    @Module({ controllers: [Slow] })
    class SlowModule {}
    await startKafka(SlowModule);
    const group = {
      consumer: { groupId: `${t}-clients` },
      subscribeToResponseOf: [t],
    };

    for (let round = 0; round < 3; round++) {
      const first = kafkaClient({
        ...group,
        consumer: { groupId: `${t}-c${round}` },
      });

      await first.connect();
      const pending = Array.from({ length: 4 }, (_, i) => first.send<number>(t, i).toPromise());

      await Bun.sleep(300);
      const second = kafkaClient({
        ...group,
        consumer: { groupId: `${t}-c${round}` },
      });

      await second.connect();
      // The native wire: numbers come back as numbers.
      expect(await Promise.all(pending)).toEqual([0, 1, 2, 3]);
    }
  }, 90000);
});

describe('Kafka reply partitions', () => {
  const metadata = (topics: Record<string, number>) => ({
    topics: new Map(
      Object.entries(topics).map(([name, partitionsCount]) => [name, { partitionsCount }]),
    ),
  });
  const members = (...ids: string[]) =>
    new Map(ids.map((id) => [id, { memberId: id, topics: ['x.reply', 'y.reply'] }]));

  test('each member gets partitions of every reply topic; the lowest is its reply partition', () => {
    const plan = replyPartitionAssigner(
      'm1',
      members('m2', 'm1', 'm3') as never,
      new Set(['x.reply', 'y.reply']),
      metadata({ 'x.reply': 3, 'y.reply': 4 }) as never,
    );
    const byMember = new Map(plan.map((p) => [p.memberId, [...p.assignments.values()]]));

    expect(lowestPartitions(byMember.get('m1')!)).toEqual(
      new Map([
        ['x.reply', 0],
        ['y.reply', 0],
      ]),
    );
    expect(lowestPartitions(byMember.get('m2')!)).toEqual(
      new Map([
        ['x.reply', 1],
        ['y.reply', 1],
      ]),
    );
    expect(lowestPartitions(byMember.get('m3')!)).toEqual(
      new Map([
        ['x.reply', 2],
        ['y.reply', 2],
      ]),
    );
    // y.reply's fourth partition goes round to the first member.
    expect(byMember.get('m1')!.find((a) => a.topic === 'y.reply')!.partitions).toEqual([0, 3]);
  });

  test("a rebalance keeps each member's reply partition (sticky), so its requests survive", () => {
    const withReply = (id: string, reply: Record<string, number>) => ({
      memberId: id,
      topics: ['x.reply'],
      metadata: encodeReplyPartitions(new Map(Object.entries(reply))),
    });
    // m3 held partition 0 and m9 partition 2 before; m1 is new and sorts first.
    const plan = replyPartitionAssigner(
      'm1',
      new Map([
        ['m3', withReply('m3', { 'x.reply': 0 })],
        ['m9', withReply('m9', { 'x.reply': 2 })],
        ['m1', withReply('m1', {})],
      ]) as never,
      new Set(['x.reply']),
      metadata({ 'x.reply': 4 }) as never,
    );
    const lowest = (id: string) =>
      lowestPartitions([...plan.find((p) => p.memberId === id)!.assignments.values()]).get(
        'x.reply',
      );

    expect([lowest('m3'), lowest('m9'), lowest('m1')]).toEqual([0, 2, 1]);
    // Partition 3 goes to a member whose reply partition is lower, never changing a lowest.
    const all = plan.flatMap((p) => [...p.assignments.values()].flatMap((a) => a.partitions));

    expect(all.sort()).toEqual([0, 1, 2, 3]);
  });

  test('fewer partitions than members: the extra member gets none of that topic', () => {
    const plan = replyPartitionAssigner(
      'a',
      members('a', 'b') as never,
      new Set(['x.reply']),
      metadata({ 'x.reply': 1 }) as never,
    );
    const b = plan.find((p) => p.memberId === 'b')!;

    expect(lowestPartitions([...b.assignments.values()]).has('x.reply')).toBe(false);
  });
});
