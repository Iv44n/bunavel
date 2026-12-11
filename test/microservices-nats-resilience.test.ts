/**
 * The NATS transport across outages, shutdowns and slow links. Needs TEST_NATS_URL; the
 * inbox permission case also TEST_NATS_PERM_URL, a NATS server whose user `noinbox`
 * (password `x`) may not subscribe to `_INBOX.>`.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { Bunavel, Controller, Module, type Application } from 'bunavel';
import { HealthCheckService, HealthModule, microserviceCheck } from 'bunavel/health';
import {
  ClientsModule,
  EventPattern,
  MessagePattern,
  RpcConnectionError,
  Transport,
  createClient,
  type ClientProxy,
  type MicroserviceApplication,
  type NatsTransportOptions,
} from 'bunavel/microservices';
import type { NatsServerTransport } from 'bunavel/microservices/nats';
import { connect } from '@nats-io/transport-node';
import { captureLogs, until } from './fixtures/microservices-helpers';
import { tcpProxy } from './fixtures/tcp-proxy';

const NATS_URL = process.env.TEST_NATS_URL;
const PERM_URL = process.env.TEST_NATS_PERM_URL;

if (process.env.TEST_REQUIRE_SERVICES && !NATS_URL)
  throw new Error('TEST_NATS_URL is required when TEST_REQUIRE_SERVICES is set');

const ns = `mr${crypto.randomUUID().slice(0, 8)}`;
const r = (name: string) => `${ns}.${name}`;
const order: unknown[] = [];
let produced = 0;
const chunk = 'x'.repeat(1024);

@Controller()
class Svc {
  @MessagePattern(r('echo'))
  echo(n: unknown) {
    order.push(n);

    return n;
  }
  @EventPattern(r('ev'))
  ev(n: unknown) {
    order.push(n);
  }
  @MessagePattern(r('slow'))
  async slow(ms: number) {
    await Bun.sleep(ms);

    return ms;
  }
  @MessagePattern(r('stream'))
  async *stream(n: number) {
    for (let i = 0; i < n; i++) {
      produced++;
      yield chunk;
    }
  }
}
@Module({ controllers: [Svc] })
class SvcModule {}

const opened: Array<{ close(): Promise<void> }> = [];

afterEach(async () => {
  for (const o of opened.splice(0).reverse()) await o.close().catch(() => {});
});

async function startNats(options: NatsTransportOptions = {}): Promise<MicroserviceApplication> {
  const app = await Bunavel.createMicroservice(SvcModule, {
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

async function proxyToNats() {
  const url = new URL(NATS_URL!);
  const proxy = await tcpProxy(url.hostname, Number(url.port));

  opened.push({ close: async () => proxy.stop() });

  return proxy;
}

/** A client through a proxy, connected, with the proxy then stopped (NATS unreachable). */
async function clientInOutage(options: NatsTransportOptions = {}, timeout = 10_000) {
  const proxy = await proxyToNats();
  const client = natsClient(timeout, {
    servers: proxy.url('nats'),
    reconnectTimeWait: 50,
    maxReconnectAttempts: -1,
    ...options,
  });

  await client.connect();
  proxy.stop();
  await until(() => !client.connected);

  return { proxy, client };
}

const settle = (p: Promise<unknown>) =>
  p.then(
    (v) => `ok:${String(v)}`,
    (e: Error) => `failed:${e.name}`,
  );

describe.skipIf(!NATS_URL)('NATS transport resilience', () => {
  test('requests in flight fail when the client reconnects', async () => {
    await startNats();
    const proxy = await proxyToNats();
    const client = natsClient(10_000, { servers: proxy.url('nats'), reconnectTimeWait: 50 });

    await client.connect();
    const pending = client
      .send(r('slow'), 1000)
      .toPromise()
      .catch((e: unknown) => e);

    await Bun.sleep(100);
    proxy.drop();
    const error = await pending;

    expect(error).toBeInstanceOf(RpcConnectionError);
    expect((error as Error).message).toContain('The NATS connection was lost');
    // Reconnected: the next request goes through.
    expect(await client.send(r('echo'), 7)).toBe(7);
  });

  test('requests and events made during an outage go out after it, in order', async () => {
    await startNats();
    const { proxy, client } = await clientInOutage();

    order.length = 0;
    // nats.js drops what is published while disconnected: the client holds these, in one queue.
    const all = [
      settle(client.send(r('echo'), 1).toPromise()),
      settle(client.emit(r('ev'), 2)),
      settle(client.send(r('echo'), 3).toPromise()),
      settle(client.emit(r('ev'), 4)),
    ];

    await Bun.sleep(150);
    proxy.start();
    expect(await Promise.all(all)).toEqual(['ok:1', 'ok:undefined', 'ok:3', 'ok:undefined']);
    await until(() => order.length === 4);
    expect(order).toEqual([1, 2, 3, 4]);
  });

  test('held messages are capped by maxHeld, and an event waits holdTimeout at most', async () => {
    const { client } = await clientInOutage({ maxHeld: 2, holdTimeout: 150 });
    const first = settle(client.emit(r('ev'), 1));
    const second = settle(client.send(r('echo'), 2).toPromise());
    const third = await client.emit(r('ev'), 3).catch((e: unknown) => e);

    expect(third).toBeInstanceOf(RpcConnectionError);
    expect((third as Error).message).toContain('maxHeld');
    const started = Date.now();

    expect(await first).toBe('failed:RpcConnectionError');
    expect(Date.now() - started).toBeLessThan(1000);
    await client.close();
    expect(await second).toBe('failed:RpcConnectionError');
  });

  test('connect() and microserviceCheck report an outage', async () => {
    const proxy = await proxyToNats();
    const options = { servers: proxy.url('nats'), reconnectTimeWait: 50, maxReconnectAttempts: -1 };

    @Module({
      imports: [
        ClientsModule.register([{ name: 'SVC', transport: Transport.NATS, options }]),
        HealthModule.forRoot({ path: null, logger: false, details: true }),
      ],
    })
    class AppModule {}
    const app: Application = await Bunavel.create(AppModule);

    opened.push(app);
    await app.init();
    const client = app.get(ClientsModule.token('SVC'));
    const health = app.get(HealthCheckService);

    await client.connect();
    expect((await health.check([microserviceCheck({ client: 'SVC' })])).status).toBe('ok');
    proxy.stop();
    await until(() => !client.connected);
    expect(await client.connect().catch((e: unknown) => e)).toBeInstanceOf(RpcConnectionError);
    expect((await health.check([microserviceCheck({ client: 'SVC' })])).status).toBe('error');
    proxy.start();
    await until(() => client.connected, 5000);
    expect((await health.check([microserviceCheck({ client: 'SVC' })])).status).toBe('ok');
  });

  test('a server keeps serving across a reconnect', async () => {
    const proxy = await proxyToNats();

    await startNats({ servers: proxy.url('nats'), reconnectTimeWait: 50 });
    const client = natsClient(300);

    expect(await client.send(r('echo'), 1)).toBe(1);
    proxy.drop();
    expect(await retry(() => client.send(r('echo'), 2).toPromise())).toBe(2);
  });

  test('a server reconnects for as long as it takes (maxReconnectAttempts -1 by default)', async () => {
    const proxy = await proxyToNats();

    // nats.js alone would give up after 10 attempts, ~100ms apart here.
    await startNats({ servers: proxy.url('nats'), reconnectTimeWait: 10, reconnectJitter: 0 });
    const client = natsClient(300);

    expect(await client.send(r('echo'), 1)).toBe(1);
    proxy.stop();
    await Bun.sleep(800);
    proxy.start();
    expect(await retry(() => client.send(r('echo'), 2).toPromise())).toBe(2);
  });

  test('a queue group member leaving loses no request routed to it', async () => {
    const a = await startNats({ queue: `${ns}-q` });

    await startNats({ queue: `${ns}-q` });
    const client = natsClient(3000);
    const pumping = { on: true };
    let n = 0;
    const all: Array<Promise<string>> = [];
    const pump = (async () => {
      while (pumping.on) {
        for (let i = 0; i < 20; i++) all.push(settle(client.send(r('slow'), 5).toPromise()));

        n += 20;
        await Bun.sleep(1);
      }
    })();

    await Bun.sleep(80);
    await a.close();
    await Bun.sleep(40);
    pumping.on = false;
    await pump;
    const results = await Promise.all(all);

    expect(results.filter((x) => x !== 'ok:5')).toEqual([]);
    expect(results.length).toBe(n);
  });

  test('requests delivered while a server stops are handled, not dropped or refused', async () => {
    const app = await startNats();
    const nc = await connect({ servers: NATS_URL });

    opened.push({ close: () => nc.close() });
    const inbox = `${ns}-inbox`;
    const replies: Array<{ response?: unknown; err?: unknown }> = [];

    nc.subscribe(inbox, { callback: (_e, m) => void replies.push(m.json()) });
    await nc.flush();

    for (let i = 0; i < 100; i++)
      nc.publish(r('echo'), JSON.stringify({ pattern: r('echo'), data: i, id: `${i}` }), {
        reply: inbox,
      });

    // Let nats.js write them (a microtask), then block the event loop: they reach the server's
    // socket, unread, before close() unsubscribes.
    for (let i = 0; i < 5; i++) await Promise.resolve();

    Bun.sleepSync(100);
    await app.close();
    await until(() => replies.length === 100);
    expect(replies.filter((x) => x.err !== undefined)).toEqual([]);
  });

  test('a streamed reply waits for the connection once 1 MiB is unflushed', async () => {
    const app = await startNats();
    const nc = (app.transport as NatsServerTransport).unwrap();
    const flush = nc.flush.bind(nc);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let flushes = 0;

    nc.flush = () => {
      flushes++;

      return gate.then(flush);
    };

    produced = 0;
    const client = natsClient(10_000);
    let got = 0;
    const reading = (async () => {
      for await (const _ of client.send(r('stream'), 4000)) got++;
    })();

    await Bun.sleep(200);
    // Paused at the first flush: about 1 MiB of 1 KiB replies, not all 4000.
    expect(flushes).toBe(1);
    expect(produced).toBeGreaterThan(900);
    expect(produced).toBeLessThan(1100);
    release();
    await reading;
    expect(got).toBe(4000);
  });
});

describe.skipIf(!PERM_URL)('NATS transport without permission for its inbox', () => {
  test('requests fail fast, and the next use tries again', async () => {
    const url = new URL(PERM_URL!);
    const client = natsClient(5000, { servers: url.host, user: 'noinbox', pass: 'x' });

    for (let i = 0; i < 2; i++) {
      const started = Date.now();
      const error = await client
        .send(r('echo'), i)
        .toPromise()
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(RpcConnectionError);
      expect((error as Error).message).toContain('could not subscribe');
      expect(Date.now() - started).toBeLessThan(2000);
      expect(client.connected).toBe(false);
    }
  });
});

async function retry<T>(fn: () => Promise<T>): Promise<T> {
  // Until resubscribed, a request finds no responder, or reaches the old subscription
  // before the NATS server saw it go, and times out.
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (error) {
      if (i >= 100) throw error;

      await Bun.sleep(20);
    }
  }
}
