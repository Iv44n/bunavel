import { afterEach, describe, expect, test } from 'bun:test';
import { Bunavel, Controller, Module } from 'bunavel';
import { HealthCheckService, HealthModule, microserviceCheck } from 'bunavel/health';
import {
  ClientsModule,
  EventPattern,
  MessagePattern,
  NO_MESSAGE_HANDLER,
  RmqContext,
  RmqRecordBuilder,
  RpcConnectionError,
  RpcException,
  RpcTimeoutError,
  Transport,
} from 'bunavel/microservices';
import { until } from './fixtures/microservices-helpers';
import {
  RMQ_URL,
  closeRmq,
  deadLetters,
  rawAmqp,
  rmqClient,
  startRmq,
  uniqueQueue,
} from './fixtures/rmq-helpers';

const events: unknown[] = [];
const seen: Array<{ pattern: string; headers: unknown; priority: unknown }> = [];

@Controller()
class Math {
  @MessagePattern('sum')
  sum(data: number[], ctx: RmqContext) {
    seen.push({
      pattern: ctx.getPattern(),
      headers: ctx.getMetadata(),
      priority: ctx.getMessage().properties.priority,
    });

    return data.reduce((a, b) => a + b, 0);
  }
  @MessagePattern({ cmd: 'obj' })
  obj(data: unknown) {
    return data;
  }
  @MessagePattern('count')
  async *count(n: number) {
    for (let i = 0; i < n; i++) yield i;
  }
  @MessagePattern('fail')
  fail() {
    throw new RpcException({ code: 'NOPE' });
  }
  @MessagePattern('crash')
  crash() {
    throw new Error('secret');
  }
  @MessagePattern('record')
  record(n: number) {
    return new RmqRecordBuilder(n * 2).setOptions({ headers: { 'x-reply': 'yes' } }).build();
  }
  @EventPattern('event')
  event(data: unknown) {
    events.push(data);
  }
}
@Module({ controllers: [Math] })
class MathModule {}

const wildcardHits: Array<[string, unknown]> = [];

@Controller()
class Topics {
  @EventPattern('orders.*')
  order(data: unknown, ctx: RmqContext) {
    wildcardHits.push([ctx.getPattern(), data]);
  }
  @MessagePattern('audit.#')
  audit(data: unknown, ctx: RmqContext) {
    return { pattern: ctx.getPattern(), data };
  }
}
@Module({ controllers: [Topics] })
class TopicsModule {}

@Controller()
class ManyHashes {
  @EventPattern('#.a.#.b.#')
  any() {}
}
@Module({ controllers: [ManyHashes] })
class ManyHashesModule {}

afterEach(closeRmq);

describe.skipIf(!RMQ_URL)('RMQ transport', () => {
  test('request–response, object patterns, streams, errors and events', async () => {
    const queue = uniqueQueue('basic');

    await startRmq(MathModule, { queue, queueOptions: { autoDelete: true } });
    const client = rmqClient({ queue, queueOptions: { autoDelete: true } });

    expect(await client.send('sum', [1, 2, 3])).toBe(6);
    expect(await client.send({ cmd: 'obj' }, { é: '🚀', n: null })).toEqual({ é: '🚀', n: null });
    const items: number[] = [];

    for await (const n of client.send<number>('count', 4)) items.push(n);

    expect(items).toEqual([0, 1, 2, 3]);
    const fail = await client
      .send('fail', null)
      .toPromise()
      .catch((e: unknown) => e);

    expect((fail as RpcException).getError()).toEqual({ code: 'NOPE' });
    const crash = await client
      .send('crash', null)
      .toPromise()
      .catch((e: unknown) => e);

    expect((crash as RpcException).getError()).toEqual({
      status: 'error',
      message: 'Internal server error',
    });
    const missing = await client
      .send('missing', null)
      .toPromise()
      .catch((e: unknown) => e);

    expect((missing as RpcException).getError()).toBe(NO_MESSAGE_HANDLER);
    events.length = 0;
    await client.emit('event', { n: 1 });
    await until(() => events.length === 1);
    expect(events).toEqual([{ n: 1 }]);
  });

  test('200 parallel requests from two clients are matched by correlation id', async () => {
    const queue = uniqueQueue('many');

    await startRmq(MathModule, { queue, queueOptions: { autoDelete: true } });
    const a = rmqClient({ queue, queueOptions: { autoDelete: true } });
    const b = rmqClient({ queue, queueOptions: { autoDelete: true } });
    const all = await Promise.all(
      Array.from({ length: 200 }, (_, i) =>
        (i % 2 ? a : b).send<number>('sum', [i, 1]).toPromise(),
      ),
    );

    expect(all).toEqual(Array.from({ length: 200 }, (_, i) => i + 1));
  });

  test('on the wire: packets, replyTo and correlationId, RmqContext, RmqRecord', async () => {
    const queue = uniqueQueue('wire');

    await startRmq(MathModule, { queue, queueOptions: { autoDelete: true } });
    const { channel } = await rawAmqp();
    const replies: Array<{ body: unknown; correlationId: unknown; headers: unknown }> = [];

    await channel.consume(
      'amq.rabbitmq.reply-to',
      (m) =>
        m &&
        replies.push({
          body: JSON.parse(m.content.toString()),
          correlationId: m.properties.correlationId,
          headers: m.properties.headers,
        }),
      { noAck: true },
    );
    seen.length = 0;
    const send = (body: object, correlationId: string, headers?: object) =>
      channel.sendToQueue(queue, Buffer.from(JSON.stringify(body)), {
        replyTo: 'amq.rabbitmq.reply-to',
        correlationId,
        headers,
        priority: 2,
      });

    send({ pattern: 'sum', data: [2, 2], id: 'wire-1' }, 'wire-1', { 'x-trace': 't1', n: 3 });
    send({ pattern: 'record', data: 5, id: 'wire-2' }, 'wire-2');
    await until(() => replies.length === 2);
    const byId = Object.fromEntries(replies.map((r) => [r.correlationId, r]));

    expect(byId['wire-1']!.body).toStrictEqual({ response: 4, isDisposed: true, id: 'wire-1' });
    expect(byId['wire-2']!.body).toStrictEqual({ response: 10, isDisposed: true, id: 'wire-2' });
    expect(byId['wire-2']!.headers).toEqual({ 'x-reply': 'yes' });
    expect(seen).toEqual([{ pattern: 'sum', headers: { 'x-trace': 't1' }, priority: 2 }]);
  });

  test('a client sends RmqRecord options and its own headers', async () => {
    const queue = uniqueQueue('record');

    await startRmq(MathModule, { queue, queueOptions: { autoDelete: true } });
    const client = rmqClient({ queue, queueOptions: { autoDelete: true }, headers: { app: 'a' } });

    seen.length = 0;
    const record = new RmqRecordBuilder([1, 1]).setOptions({ priority: 7, headers: { x: 'y' } });

    expect(await client.send('sum', record.build())).toBe(2);
    // With JSON the native wire's marker is in the envelope: the headers are the caller's.
    expect(seen).toEqual([{ pattern: 'sum', headers: { app: 'a', x: 'y' }, priority: 7 }]);
  });

  test('wildcards route through a topic exchange with * and #', async () => {
    const queue = uniqueQueue('topics');

    await startRmq(TopicsModule, { queue, wildcards: true, queueOptions: { autoDelete: true } });
    const client = rmqClient({ queue, wildcards: true });

    wildcardHits.length = 0;
    await client.emit('orders.created', { id: 1 });
    await client.emit('orders.created.extra', { id: 2 }); // `*` is one word: not routed
    expect(await client.send('audit.user.login', 'x')).toEqual({
      pattern: 'audit.user.login',
      data: 'x',
    });
    await until(() => wildcardHits.length === 1);
    await Bun.sleep(50);
    expect(wildcardHits).toEqual([['orders.created', { id: 1 }]]);
    const { channel } = await rawAmqp();

    await channel.deleteExchange(queue).catch(() => {});
  });

  test('wildcards: a pattern the broker refuses to bind fails listen() and is named', async () => {
    const queue = uniqueQueue('hashes');
    const listening = startRmq(ManyHashesModule, {
      queue,
      wildcards: true,
      queueOptions: { autoDelete: true },
    });
    // RabbitMQ 4 refuses three `#` words in a binding; older brokers accept it.
    const outcome = await listening.then(
      () => undefined,
      (err: Error) => err,
    );

    if (outcome) expect(outcome.message).toContain("'#.a.#.b.#'");

    const { channel } = await rawAmqp();

    await channel.deleteExchange(queue).catch(() => {});
  });

  test('no handler: answered, and with noAck: false nacked without requeue', async () => {
    const queue = uniqueQueue('nohandler');
    const dead = await deadLetters(queue);
    const { logs } = await startRmq(MathModule, {
      queue,
      noAck: false,
      queueOptions: dead.queueOptions,
    });
    const client = rmqClient({ queue, queueOptions: dead.queueOptions });
    const error = await client
      .send('nobody', 1)
      .toPromise()
      .catch((e: unknown) => e);

    expect((error as RpcException).getError()).toBe(NO_MESSAGE_HANDLER);
    await client.emit('nobody.event', 2);
    await until(() => dead.received.length === 2);
    expect(dead.received.map((m) => (m as { data: unknown }).data).sort()).toEqual([1, 2]);
    expect(logs.warnings.some((w) => w.includes('negative acknowledged'))).toBe(true);
    await dead.cleanup();
  });

  test('an oversized message is skipped unparsed: answered and dead-lettered', async () => {
    const queue = uniqueQueue('oversized');
    const dead = await deadLetters(queue);
    const options = { queue, noAck: false, maxMessageSize: 200, queueOptions: dead.queueOptions };
    const { logs } = await startRmq(MathModule, options);
    const client = rmqClient({ queue, queueOptions: dead.queueOptions });
    const error = await client
      .send(
        'sum',
        Array.from({ length: 100 }, () => 1),
      )
      .toPromise()
      .catch((e: unknown) => e);

    expect((error as RpcException).getError()).toMatch(/exceeds the maximum allowed length/);
    expect(await client.send('sum', [1, 2])).toBe(3);
    await until(() => dead.received.length === 1);
    expect(logs.errors.some((e) => e.message.includes('message skipped'))).toBe(true);
    await dead.cleanup();
  });

  test('wildcards: a routing key naming another handler than the pattern is dropped', async () => {
    const queue = uniqueQueue('mismatch');
    const dead = await deadLetters(queue);
    const { logs } = await startRmq(TopicsModule, {
      queue,
      wildcards: true,
      noAck: false,
      queueOptions: dead.queueOptions,
    });
    const { channel } = await rawAmqp();

    wildcardHits.length = 0;
    // Routed by `orders.created` (the `orders.*` handler), but names `audit.x` in the body.
    channel.publish(
      queue,
      'orders.created',
      Buffer.from(JSON.stringify({ pattern: 'audit.x', data: 1 })),
    );
    await until(() => dead.received.length === 1);
    expect(wildcardHits).toEqual([]);
    expect(logs.warnings.some((w) => w.includes('routing key'))).toBe(true);
    await channel.deleteExchange(queue).catch(() => {});
    await dead.cleanup();
  });

  test('no server consuming: send() times out', async () => {
    const queue = uniqueQueue('timeout');
    const client = rmqClient({ queue, queueOptions: { autoDelete: false } }, 150);
    const error = await client
      .send('sum', [1])
      .toPromise()
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(RpcTimeoutError);
    const { channel } = await rawAmqp();

    await channel.deleteQueue(queue);
  });

  test('an unreachable broker: connect() and send() reject with RpcConnectionError', async () => {
    const client = rmqClient({ urls: ['amqp://127.0.0.1:1'], connectTimeout: 2000 });

    await expect(client.connect()).rejects.toBeInstanceOf(RpcConnectionError);
    const error = await client
      .send('sum', [1])
      .toPromise()
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(RpcConnectionError);
    expect(client.connected).toBe(false);
  });

  test('listen() fails after maxConnectionAttempts', async () => {
    const queue = uniqueQueue('noconn');

    await expect(
      startRmq(MathModule, {
        queue,
        urls: ['amqp://127.0.0.1:1'],
        maxConnectionAttempts: 1,
      }),
    ).rejects.toThrow('could not connect');
  });

  test('microserviceCheck: up through a client or inline, down when unreachable', async () => {
    const queue = uniqueQueue('health');

    @Module({
      imports: [
        ClientsModule.register([
          {
            name: 'MATH',
            transport: Transport.RMQ,
            options: { urls: [RMQ_URL!], queue, queueOptions: { autoDelete: true } },
          },
        ]),
        HealthModule.forRoot({ path: null, logger: false, details: true }),
      ],
    })
    class AppModule {}
    const app = await Bunavel.create(AppModule);

    await app.init();

    try {
      const result = await app.get(HealthCheckService).check([
        microserviceCheck({ client: 'MATH' }),
        microserviceCheck({
          transport: Transport.RMQ,
          options: { urls: [RMQ_URL!], queue, queueOptions: { autoDelete: true } },
        }),
        microserviceCheck({
          name: 'gone',
          transport: Transport.RMQ,
          options: { urls: ['amqp://127.0.0.1:1'], connectTimeout: 1000 },
        }),
      ]);

      expect(Object.keys(result.info ?? {}).sort()).toEqual(['microservice', 'microservice:MATH']);
      expect(Object.keys(result.error ?? {})).toEqual(['gone']);
    } finally {
      await app.close();
    }
  });
});
