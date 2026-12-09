/**
 * The Redis transport with `streams` (native wire, TEST_REDIS_URL): requests and events in a
 * stream per pattern, read by consumer groups; replies over pub/sub on each client's own
 * channel. Competing servers of one group, every group gets each event, requests waiting in
 * the stream for a server, expired requests acked unrun, and the options refused.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { RedisClient } from 'bun';
import { Bunavel, Controller, Module } from 'bunavel';
import {
  createClient,
  EventPattern,
  MessagePattern,
  RedisStreamsClientTransport,
  Transport,
  type ClientOptions,
  type MicroserviceOptions,
  type RedisStreamsOptions,
} from 'bunavel/microservices';
import { refuseCluster } from '../packages/microservices/src/transports/redis/streams/streams-keys';
import { captureLogs, until } from './fixtures/microservices-helpers';

const REDIS_URL = process.env.TEST_REDIS_URL;

const opened: Array<{ close(): Promise<void> }> = [];
afterEach(async () => {
  for (const item of opened.splice(0).reverse()) await item.close().catch(() => {});
});

let tests = 0;
/** Names of their own for one test: its patterns and its prefix. */
function names() {
  const n = `s${++tests}${crypto.randomUUID().slice(0, 6)}`;
  return { echo: `${n}.echo`, count: `${n}.count`, seen: `${n}.seen`, prefix: `bvtest:${n}` };
}

type Seen = Array<{ server: string; data: unknown }>;

function module(n: ReturnType<typeof names>, who: string, seen: Seen, ran: Seen) {
  @Controller()
  class Streams {
    @MessagePattern(n.echo)
    echo(data: unknown) {
      ran.push({ server: who, data });
      return { echoed: data, by: who };
    }
    @MessagePattern(n.count)
    async *count(total: number) {
      for (let i = 0; i < total; i++) yield i;
    }
    @EventPattern(n.seen)
    seen(data: unknown) {
      seen.push({ server: who, data });
    }
  }
  @Module({ controllers: [Streams] })
  class StreamsModule {}
  return StreamsModule;
}

async function server(
  n: ReturnType<typeof names>,
  name: string,
  streams: RedisStreamsOptions = {},
  seen: Seen = [],
  ran: Seen = [],
) {
  const app = await Bunavel.createMicroservice(module(n, name, seen, ran), {
    transport: Transport.REDIS,
    wire: 'native',
    options: { url: REDIS_URL, streams: { prefix: n.prefix, block: 200, ...streams } },
  } as MicroserviceOptions);
  const logs = captureLogs();
  app.logger = logs.logger;
  opened.push(app);
  await app.listen();
  return { app, logs, seen, ran };
}

function client(n: ReturnType<typeof names>, timeout = 3000) {
  const proxy = createClient({
    transport: Transport.REDIS,
    wire: 'native',
    options: { url: REDIS_URL, streams: { prefix: n.prefix } },
    timeout,
  } as ClientOptions);
  opened.push(proxy);
  return proxy;
}

describe.skipIf(!REDIS_URL)('Redis streams', () => {
  test('requests, streamed replies and events go through the streams', async () => {
    const n = names();
    const { seen } = await server(n, 'a');
    const c = client(n);
    expect(await c.send(n.echo, { x: 1 })).toEqual({ echoed: { x: 1 }, by: 'a' });
    const items: number[] = [];
    for await (const i of c.send<number>(n.count, 5)) items.push(i);
    expect(items).toEqual([0, 1, 2, 3, 4]);
    await c.emit(n.seen, 'hello');
    await until(() => seen.length === 1, 3000);
    expect(seen).toEqual([{ server: 'a', data: 'hello' }]);
  });

  test('the servers of a group share the requests: each is handled once', async () => {
    const n = names();
    const ran: Seen = [];
    await server(n, 'a', {}, [], ran);
    await server(n, 'b', {}, [], ran);
    const c = client(n);
    const replies = await Promise.all(Array.from({ length: 20 }, (_, i) => c.send(n.echo, i)));
    expect(replies.map((r) => (r as { echoed: number }).echoed)).toEqual(
      Array.from({ length: 20 }, (_, i) => i),
    );
    expect(ran.map((r) => r.data).sort((x, y) => Number(x) - Number(y))).toEqual(
      Array.from({ length: 20 }, (_, i) => i),
    );
  });

  test('every group gets each event', async () => {
    const n = names();
    const seen: Seen = [];
    await server(n, 'orders', { group: 'orders' }, seen);
    await server(n, 'audit', { group: 'audit' }, seen);
    await client(n).emit(n.seen, 'created');
    await until(() => seen.length === 2, 3000);
    expect(seen.map((s) => s.server).sort()).toEqual(['audit', 'orders']);
  });

  test('a request made while its servers are down is answered once one starts', async () => {
    const n = names();
    const first = await server(n, 'a');
    await first.app.close();
    const c = client(n, 5000);
    // Awaited now: a reply stream sends its request when it is first awaited.
    const reply = Promise.resolve(c.send(n.echo, 'waited'));
    await Bun.sleep(300);
    await server(n, 'b');
    expect(await reply).toEqual({ echoed: 'waited', by: 'b' });
  });

  test('a request past its deadline is acked without running', async () => {
    const n = names();
    const first = await server(n, 'a');
    await first.app.close();
    await expect(Promise.resolve(client(n, 200).send(n.echo, 'late'))).rejects.toThrow(
      'within 200ms',
    );
    const { ran } = await server(n, 'b');
    const redis = new RedisClient(REDIS_URL);
    opened.push({ close: async () => redis.close() });
    const key = `${n.prefix}:{${n.echo}}:in`;
    // Long enough for the server to have read, and acked, what waited.
    await Bun.sleep(600);
    expect(ran).toEqual([]);
    expect(await redis.send('XPENDING', [key, 'bunavel'])).toEqual([0, null, null, null]);
  });

  test('a request from a client whose clock is an hour behind still runs', async () => {
    const n = names();
    const { ran } = await server(n, 'a');
    const transport = new RedisStreamsClientTransport(
      { url: REDIS_URL, streams: { prefix: n.prefix } },
      undefined,
      { wire: 'native' },
    );
    opened.push(transport);
    await transport.connect();
    const replies: unknown[] = [];
    const failures: Error[] = [];
    const realNow = Date.now;
    Date.now = () => realNow() - 3_600_000;
    try {
      // The entry's fields are made at once, on the client's (skewed) clock.
      transport.send(
        { pattern: n.echo, data: 'skewed', id: crypto.randomUUID() },
        { packet: (p) => replies.push(p.response), fail: (e) => failures.push(e) },
        { timeout: 3000 },
      );
    } finally {
      Date.now = realNow;
    }
    await until(() => replies.length > 0 || failures.length > 0, 3000);
    expect(failures).toEqual([]);
    expect(ran).toEqual([{ server: 'a', data: 'skewed' }]);
  });

  test("a request older than its timeout, by its entry's time, is acked unrun, with a warning", async () => {
    const n = names();
    const first = await server(n, 'a');
    await first.app.close();
    const redis = new RedisClient(REDIS_URL);
    opened.push({ close: async () => redis.close() });
    const key = `${n.prefix}:{${n.echo}}:in`;
    const d = JSON.stringify({ pattern: n.echo, data: 'old' });
    const r = `${n.prefix}:r:${crypto.randomUUID()}`;
    const [seconds] = (await redis.send('TIME', [])) as [string];
    const tenSecondsAgo = Number(seconds) * 1000 - 10_000;
    // Added 10 s ago (by Redis's clock) with a 1 s timeout; and one of an earlier client,
    // with an absolute deadline already past.
    await redis.send('XADD', [
      key,
      `${tenSecondsAgo}-0`,
      'v',
      '1',
      'k',
      'req',
      'id',
      '1',
      'd',
      d,
      'r',
      r,
      't',
      '1000',
    ]);
    await redis.send('XADD', [
      key,
      '*',
      'v',
      '1',
      'k',
      'req',
      'id',
      '2',
      'd',
      d,
      'r',
      r,
      'x',
      String(Date.now() - 1000),
    ]);
    const { ran, logs } = await server(n, 'b');
    await until(() => logs.warnings.some((w) => w.includes('expired before they ran')), 3000);
    await Bun.sleep(200);
    expect(ran).toEqual([]);
    expect(await redis.send('XPENDING', [key, 'bunavel'])).toEqual([0, null, null, null]);
  });

  test('a request waits for the reply subscriber to be back before it is added', async () => {
    const n = names();
    await server(n, 'a');
    const transport = new RedisStreamsClientTransport(
      { url: REDIS_URL, streams: { prefix: n.prefix } },
      undefined,
      { wire: 'native' },
    );
    opened.push(transport);
    await transport.connect();
    // As after a reconnect: the subscriber isn't subscribed again yet.
    const back = Promise.withResolvers<void>();
    const { pubsub } = (transport as unknown as { conn: { pubsub: { ready?(): Promise<void> } } })
      .conn;
    pubsub.ready = () => back.promise;
    const replies: unknown[] = [];
    transport.send(
      { pattern: n.echo, data: 'later', id: crypto.randomUUID() },
      { packet: (p) => replies.push(p.response), fail: () => {} },
      { timeout: 3000 },
    );
    const redis = new RedisClient(REDIS_URL);
    opened.push({ close: async () => redis.close() });
    const key = `${n.prefix}:{${n.echo}}:in`;
    await Bun.sleep(150);
    expect(Number(await redis.send('XLEN', [key]))).toBe(0);
    back.resolve();
    await until(() => replies.length > 0, 3000);
    expect(replies).toEqual([{ echoed: 'later', by: 'a' }]);
  });

  test('a request given up while the subscriber was away is not added when it is back', async () => {
    const n = names();
    const { ran } = await server(n, 'a');
    const transport = new RedisStreamsClientTransport(
      { url: REDIS_URL, streams: { prefix: n.prefix } },
      undefined,
      { wire: 'native' },
    );
    opened.push(transport);
    await transport.connect();
    const back = Promise.withResolvers<void>();
    const { pubsub } = (transport as unknown as { conn: { pubsub: { ready?(): Promise<void> } } })
      .conn;
    pubsub.ready = () => back.promise;
    const id = crypto.randomUUID();
    transport.send(
      { pattern: n.echo, data: 'gone', id },
      { packet: () => {}, fail: () => {} },
      { timeout: 3000 },
    );
    await Bun.sleep(50);
    // Its timeout ran out meanwhile.
    transport.cancel(id);
    back.resolve();
    await Bun.sleep(300);
    const redis = new RedisClient(REDIS_URL);
    opened.push({ close: async () => redis.close() });
    expect(Number(await redis.send('XLEN', [`${n.prefix}:{${n.echo}}:in`]))).toBe(0);
    expect(ran).toEqual([]);
  });

  test("a request whose reply channel isn't a client's is dropped", async () => {
    const n = names();
    const { logs, ran } = await server(n, 'a');
    const redis = new RedisClient(REDIS_URL);
    opened.push({ close: async () => redis.close() });
    const key = `${n.prefix}:{${n.echo}}:in`;
    const d = JSON.stringify({ pattern: n.echo, data: 1 });
    await redis.send('XADD', [key, '*', 'v', '1', 'k', 'req', 'id', '1', 'd', d, 'r', 'evil']);
    await until(() => logs.warnings.some((w) => w.includes('reply channel')), 3000);
    expect(ran).toEqual([]);
  });

  test('streams need the native wire, no wildcards, and no Cluster', async () => {
    expect(() =>
      createClient({
        transport: Transport.REDIS,
        wire: 'nest',
        options: { url: REDIS_URL, streams: true },
      }),
    ).toThrow("REDIS: `streams` needs wire: 'native'");
    expect(() =>
      createClient({
        transport: Transport.REDIS,
        wire: 'native',
        options: { url: REDIS_URL, streams: true, wildcards: true },
      }),
    ).toThrow("`streams` and `wildcards` don't go together");
    expect(
      () => new RedisStreamsClientTransport({ streams: true }, undefined, { wire: 'nest' }),
    ).toThrow("REDIS: `streams` needs wire: 'native'");
    const cluster = { send: async () => '# Cluster\r\ncluster_enabled:1\r\n' } as never;
    await expect(refuseCluster(cluster)).rejects.toThrow("doesn't support Redis Cluster");
  });
});
