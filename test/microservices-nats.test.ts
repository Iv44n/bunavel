import { afterEach, describe, expect, test } from 'bun:test';
import { SQL } from 'bun';
import { connect, headers as natsHeaders, type NatsConnection } from '@nats-io/transport-node';
import { Bunavel, Controller, Module, type Application } from 'bunavel';
import { HealthCheckService, HealthModule, microserviceCheck } from 'bunavel/health';
import {
  ClientsModule,
  EventPattern,
  MessagePattern,
  NatsContext,
  NatsRecord,
  NatsRecordBuilder,
  RpcConnectionError,
  RpcException,
  RpcTimeoutError,
  Transport,
  createClient,
  type ClientProxy,
  type MicroserviceApplication,
  type NatsTransportOptions,
} from 'bunavel/microservices';
import { NatsClientTransport } from 'bunavel/microservices/nats';
import { Outbox, OutboxModule, OutboxRelay, microservicePublisher } from 'bunavel/outbox';
import { captureLogs, until } from './fixtures/microservices-helpers';

const NATS_URL = process.env.TEST_NATS_URL;

if (process.env.TEST_REQUIRE_SERVICES && !NATS_URL)
  throw new Error('TEST_NATS_URL is required when TEST_REQUIRE_SERVICES is set');

// Subjects are per test run, so parallel runs against one NATS don't cross.
const ns = `ms${crypto.randomUUID().slice(0, 8)}`;
const p = (name: string) => `${ns}.${name}`;
const events: unknown[] = [];

@Controller()
class Math {
  @MessagePattern(p('sum'))
  sum(data: number[], ctx: NatsContext) {
    return { sum: data.reduce((a, b) => a + b, 0), subject: ctx.getSubject() };
  }
  @MessagePattern({ cmd: p('obj') })
  obj(data: unknown) {
    return data;
  }
  @MessagePattern(p('slow'))
  async slow(ms: number) {
    await Bun.sleep(ms);

    return ms;
  }
  @MessagePattern(p('count'))
  async *count(n: number) {
    for (let i = 0; i < n; i++) yield i;
  }
  @MessagePattern(p('fail'))
  fail() {
    throw new RpcException({ code: 'NOPE' });
  }
  @MessagePattern(p('headers'))
  headers(_: unknown, ctx: NatsContext) {
    const h = ctx.getHeaders();

    return { version: h?.get('x-version') ?? null, tenant: h?.get('x-tenant') ?? null };
  }
  @MessagePattern(p('record'))
  record(data: string) {
    return new NatsRecordBuilder(data.toUpperCase()).setHeaders({ 'x-served-by': 'math' }).build();
  }
  @MessagePattern(p('time.*'))
  time(_: unknown, ctx: NatsContext) {
    return { subject: ctx.getSubject(), pattern: ctx.getPattern() };
  }
  @MessagePattern(p('time.utc'))
  utc() {
    return 'exact';
  }
  @MessagePattern(p('u.*'))
  anyU(_: unknown, ctx: NatsContext) {
    return `wild:${ctx.getSubject()}`;
  }
  @EventPattern(p('u.evonly'))
  evonly(data: unknown) {
    events.push(['evonly', data]);
  }
  @MessagePattern(p('big'))
  big(n: number) {
    return 'x'.repeat(n);
  }
  @EventPattern(p('event'))
  event(data: unknown) {
    events.push(data);
  }
}
@Module({ controllers: [Math] })
class MathModule {}

const opened: Array<{ close(): Promise<void> }> = [];

afterEach(async () => {
  for (const o of opened.splice(0).reverse()) await o.close().catch(() => {});
});

async function startNats(
  options: NatsTransportOptions = {},
  root: unknown = MathModule,
): Promise<MicroserviceApplication> {
  const app = await Bunavel.createMicroservice(root as typeof MathModule, {
    transport: Transport.NATS,
    options: { servers: NATS_URL, ...options },
  });

  app.logger = captureLogs().logger;
  opened.push(app);
  await app.listen();

  return app;
}

function natsClient(timeout?: number, options: NatsTransportOptions = {}): ClientProxy {
  const client = createClient({
    transport: Transport.NATS,
    options: { servers: NATS_URL, ...options },
    timeout,
  });

  opened.push(client);

  return client;
}

async function raw(): Promise<NatsConnection> {
  const nc = await connect({ servers: NATS_URL });

  opened.push({ close: () => nc.close() });

  return nc;
}

describe.skipIf(!NATS_URL)('NATS transport', () => {
  test('request–response, object patterns, streams, errors and events', async () => {
    await startNats();
    const client = natsClient();

    expect(await client.send(p('sum'), [1, 2, 3])).toEqual({ sum: 6, subject: p('sum') });
    expect(await client.send({ cmd: p('obj') }, { é: '🚀' })).toEqual({ é: '🚀' });
    const seen: number[] = [];

    for await (const n of client.send<number>(p('count'), 3)) seen.push(n);

    expect(seen).toEqual([0, 1, 2]);
    const error = await client
      .send(p('fail'), null)
      .toPromise()
      .catch((e: unknown) => e);

    expect((error as RpcException).getError()).toEqual({ code: 'NOPE' });
    events.length = 0;
    await client.emit(p('event'), { n: 1 });
    await until(() => events.length === 1);
    expect(events).toEqual([{ n: 1 }]);
  });

  test('a request is a packet on the subject, answered on its reply subject', async () => {
    await startNats();
    const nc = await raw();
    const reply = await nc.request(
      p('sum'),
      JSON.stringify({ pattern: p('sum'), data: [2, 2], id: 'wire-1' }),
      { timeout: 2000 },
    );

    expect(reply.json()).toStrictEqual({
      response: { sum: 4, subject: p('sum') },
      isDisposed: true,
      id: 'wire-1',
    });
    // A message another system published (no pattern, no data) is an event with it as data.
    events.length = 0;
    nc.publish(p('event'), JSON.stringify({ from: 'elsewhere' }));
    // A reply packet that strays onto a handler's subject is skipped, not run as an event.
    nc.publish(p('event'), JSON.stringify({ id: 'x', response: 1, isDisposed: true }));
    await until(() => events.length === 1);
    await Bun.sleep(50);
    expect(events).toEqual([{ from: 'elsewhere' }]);
  });

  test('wildcard patterns get the subject the message came on', async () => {
    await startNats();
    const client = natsClient();

    expect(await client.send(p('time.us'), null)).toEqual({
      subject: p('time.us'),
      pattern: p('time.*'),
    });
    // A subject with a handler of its own is answered by it alone, not by the wildcard too.
    const nc = await raw();
    const replies: unknown[] = [];

    nc.subscribe(`${ns}-inbox`, { callback: (_e, m) => void replies.push(m.json()) });
    nc.publish(p('time.utc'), JSON.stringify({ pattern: p('time.utc'), data: null, id: 'u' }), {
      reply: `${ns}-inbox`,
    });
    await until(() => replies.length === 1);
    await Bun.sleep(50);
    expect(replies).toEqual([{ response: 'exact', isDisposed: true, id: 'u' }]);
  });

  test('a request on a subject with only an event handler: the event runs, the wildcard answers', async () => {
    await startNats();
    const client = natsClient();

    events.length = 0;
    expect(await client.send(p('u.evonly'), 5)).toBe(`wild:${p('u.evonly')}`);
    await until(() => events.length === 1);
    expect(events).toEqual([['evonly', 5]]);
  });

  test('headers: client defaults, a NatsRecord, and a handler returning one', async () => {
    await startNats();
    const client = natsClient(undefined, { headers: { 'x-tenant': 'acme', 'x-version': '1' } });

    expect(await client.send(p('headers'), null)).toEqual({ version: '1', tenant: 'acme' });
    // The record's headers win over the client's.
    const record = new NatsRecordBuilder({}).setHeaders({ 'x-version': '2' }).build();

    expect(await client.send(p('headers'), record)).toEqual({ version: '2', tenant: 'acme' });
    // A returned record's data is the reply; its headers go on the reply message.
    expect(await client.send(p('record'), 'abc')).toBe('ABC');
    const nc = await raw();
    const h = natsHeaders();

    h.set('x-version', '3');
    const reply = await nc.request(
      p('record'),
      JSON.stringify({ pattern: p('record'), data: 'x', id: '1' }),
      {
        timeout: 2000,
        headers: h,
      },
    );

    expect(reply.headers?.get('x-served-by')).toBe('math');
    expect(reply.json()).toEqual({ response: 'X', isDisposed: true, id: '1' });
    const built = new NatsRecordBuilder(1).setHeaders({ a: 'b' }).build();

    expect(built).toBeInstanceOf(NatsRecord);
    expect([built.data, built.headers]).toEqual([1, { a: 'b' }]);
  });

  test('two servers in one queue group share the messages, none twice', async () => {
    const seen: Array<[string, number]> = [];

    const make = (tag: string) => {
      @Controller()
      class Worker {
        @MessagePattern(p('job'))
        job(n: number) {
          seen.push([tag, n]);

          return tag;
        }
        @EventPattern(p('tick'))
        tick(n: number) {
          seen.push([tag, -n - 1]);
        }
      }
      @Module({ controllers: [Worker] })
      class WorkerModule {}

      return WorkerModule;
    };

    await startNats({ queue: `${ns}-workers` }, make('a'));
    await startNats({ queue: `${ns}-workers` }, make('b'));
    const client = natsClient();
    const replies = await Promise.all(
      Array.from({ length: 100 }, (_, i) => client.send<string>(p('job'), i).toPromise()),
    );

    for (let i = 0; i < 100; i++) await client.emit(p('tick'), i);

    await until(() => seen.length === 200);
    await Bun.sleep(50);
    expect(seen.length).toBe(200);
    const jobs = seen.filter(([, n]) => n >= 0).map(([, n]) => n);
    const ticks = seen.filter(([, n]) => n < 0).map(([, n]) => -n - 1);

    expect(jobs.sort((x, y) => x - y)).toEqual(Array.from({ length: 100 }, (_, i) => i));
    expect(ticks.sort((x, y) => x - y)).toEqual(Array.from({ length: 100 }, (_, i) => i));
    expect(replies.filter((r) => r === 'a').length).toBeGreaterThan(0);
    expect(replies.filter((r) => r === 'b').length).toBeGreaterThan(0);
  });

  test('without a queue group every server gets each event', async () => {
    events.length = 0;
    await startNats();
    await startNats();
    const client = natsClient();

    await client.emit(p('event'), 'both');
    await until(() => events.length === 2);
    expect(events).toEqual(['both', 'both']);
  });

  test('with confirm: true, concurrent emits share one flush, and each resolves once the server has its event', async () => {
    events.length = 0;
    await startNats();
    const transport = new NatsClientTransport({ servers: NATS_URL, confirm: true });
    const client = createClient({ customClass: () => transport });

    opened.push(client);
    await client.connect();
    const nc = transport.unwrap();
    const flush = nc.flush.bind(nc);
    let flushes = 0;

    nc.flush = () => {
      flushes++;

      return flush();
    };

    await Promise.all(Array.from({ length: 50 }, (_, i) => client.emit(p('event'), i)));
    expect(flushes).toBe(1);
    // Published after that flush's PING went out: a flush of its own.
    await client.emit(p('event'), 50);
    expect(flushes).toBe(2);
    await until(() => events.length === 51);
    expect(events).toEqual(Array.from({ length: 51 }, (_, i) => i));
  });

  test('with confirm: true, a failed shared flush rejects every emit that shares it', async () => {
    await startNats();
    const transport = new NatsClientTransport({ servers: NATS_URL, confirm: true });
    const client = createClient({ customClass: () => transport });

    opened.push(client);
    await client.connect();
    transport.unwrap().flush = () => Promise.reject(new Error('connection dropped'));
    const outcomes = await Promise.all(
      Array.from({ length: 5 }, (_, i) =>
        client.emit(p('event'), i).then(
          () => 'resolved',
          (error: Error) => `${error.name}: ${error.message}`,
        ),
      ),
    );

    expect(outcomes).toEqual(
      Array.from({ length: 5 }, () => 'RpcConnectionError: Could not publish: connection dropped'),
    );
  });

  test('200 parallel requests from two clients are matched', async () => {
    await startNats();
    const a = natsClient();
    const b = natsClient();
    const all = await Promise.all(
      Array.from({ length: 200 }, (_, i) =>
        (i % 2 ? a : b).send<{ sum: number }>(p('sum'), [i, 1]).toPromise(),
      ),
    );

    expect(all.map((r) => r.sum)).toEqual(Array.from({ length: 200 }, (_, i) => i + 1));
  });

  test('no server: send() fails at once with RpcConnectionError (no responders)', async () => {
    const client = natsClient(5000);
    const started = Date.now();
    const error = await client
      .send(p('nobody'), null)
      .toPromise()
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(RpcConnectionError);
    expect((error as Error).message).toContain('no subscribers');
    expect(Date.now() - started).toBeLessThan(2000);
  });

  test('a slow handler: send() times out', async () => {
    await startNats();
    const client = natsClient(100);
    const error = await client
      .send(p('slow'), 500)
      .toPromise()
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(RpcTimeoutError);
  });

  test('a reply over max_payload is answered with Internal server error', async () => {
    await startNats();
    const client = natsClient();
    const nc = await raw();
    const max = nc.info!.max_payload;
    const error = await client
      .send(p('big'), max + 10)
      .toPromise()
      .catch((e: unknown) => e);

    expect((error as RpcException).getError()).toEqual({
      status: 'error',
      message: 'Internal server error',
    });
  });

  test('close() drains a handler in flight, and its reply is still sent', async () => {
    const app = await startNats();
    const client = natsClient();
    const pending = client.send(p('slow'), 150).toPromise();

    await Bun.sleep(40);
    const closing = app.close();

    await Bun.sleep(20);
    // Unsubscribed while draining: a new request has no responder.
    const late = await client
      .send(p('sum'), [1])
      .toPromise()
      .catch((e: unknown) => e);

    expect(late).toBeInstanceOf(RpcConnectionError);
    expect(await pending).toBe(150);
    await closing;
  });

  test('connect() and `connected` reflect the NATS connection', async () => {
    const dead = natsClient(undefined, {
      servers: 'nats://127.0.0.1:1',
      reconnect: false,
      timeout: 300,
    });

    expect(await dead.connect().catch((e: unknown) => e)).toBeInstanceOf(RpcConnectionError);
    expect(dead.connected).toBe(false);
    const live = natsClient();

    expect(live.connected).toBe(false);
    await live.connect();
    expect(live.connected).toBe(true);
    await live.close();
    expect(live.connected).toBe(false);
  });

  test('microserviceCheck: up through a client or inline, down when unreachable', async () => {
    await startNats();
    @Module({
      imports: [
        ClientsModule.register([
          { name: 'MATH', transport: Transport.NATS, options: { servers: NATS_URL } },
        ]),
        HealthModule.forRoot({ path: null, logger: false, details: true }),
      ],
    })
    class AppModule {}
    const app: Application = await Bunavel.create(AppModule);

    opened.push(app);
    await app.init();
    const result = await app.get(HealthCheckService).check([
      microserviceCheck({ client: 'MATH' }),
      microserviceCheck({ transport: Transport.NATS, options: { servers: NATS_URL } }),
      microserviceCheck({
        name: 'gone',
        transport: Transport.NATS,
        options: { servers: 'nats://127.0.0.1:1', reconnect: false, timeout: 300 },
      }),
    ]);

    expect(result.status).toBe('error');
    expect(Object.keys(result.info ?? {}).sort()).toEqual(['microservice', 'microservice:MATH']);
    expect(Object.keys(result.error ?? {})).toEqual(['gone']);
  });

  test('microservicePublisher emits outbox messages over NATS', async () => {
    events.length = 0;
    await startNats();
    const sql = new SQL(':memory:');

    opened.push(sql);
    @Module({
      imports: [
        ClientsModule.register([
          { name: 'MATH', transport: Transport.NATS, options: { servers: NATS_URL } },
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

    await outbox.transaction((tx) => outbox.add(tx, { topic: p('event'), payload: { id: 9 } }));
    expect((await app.get(OutboxRelay).runOnce()).published).toBe(1);
    await until(() => events.length === 1);
    expect(events).toEqual([{ id: 9 }]);
  });
});
