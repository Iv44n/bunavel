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
  Transport,
  type ClientOptions,
  type MicroserviceOptions,
  type RedisStreamsOptions,
} from 'bunavel/microservices';
import { RedisStreamsClientTransport } from 'bunavel/microservices/redis';
import { refuseCluster } from '../packages/microservices/src/transports/redis/streams/streams-keys';
import { captureLogs, until } from './fixtures/microservices-helpers';
import { RedisClock } from '../packages/microservices/src/transports/redis/streams/streams-clock';
import { StreamsReader } from '../packages/microservices/src/transports/redis/streams/streams-read';
import { RunningEntries } from '../packages/microservices/src/transports/redis/streams/streams-reclaim';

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

/** Polls an async condition until it holds, or fails after `ms`. */
async function poll(fn: () => Promise<boolean>, ms = 3000): Promise<void> {
  const end = Date.now() + ms;

  while (!(await fn())) {
    if (Date.now() > end) throw new Error('timed out waiting for condition');

    await Bun.sleep(20);
  }
}

/** The subscriber connection that appears beside `before` (polled: it may take a moment). */
async function newSubscriber(raw: RedisClient, before: string[]): Promise<string> {
  for (let i = 0; i < 100; i++) {
    const added = (await subscriberIds(raw)).filter((id) => !before.includes(id));

    if (added.length === 1) return added[0]!;

    await Bun.sleep(20);
  }

  throw new Error('no new subscriber connection appeared');
}

/** The ids of the connections subscribed to a channel. */
async function subscriberIds(raw: RedisClient): Promise<string[]> {
  const list = String(await raw.send('CLIENT', ['LIST']));

  return list
    .split('\n')
    .filter((line) => / sub=[1-9]/.test(line))
    .map((line) => /id=(\d+)/.exec(line)![1]!);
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

  /** A server of `routes` event patterns and an echo, whose handlers take `ms`. */
  async function busyServer(
    n: ReturnType<typeof names>,
    routes: string[],
    ms: number,
    streams: RedisStreamsOptions = {},
    extra: Partial<MicroserviceOptions> = {},
  ) {
    const track = { runs: 0, now: 0, most: 0 };

    const slow = async () => {
      track.runs++;
      track.most = Math.max(track.most, ++track.now);
      await Bun.sleep(ms);
      track.now--;
    };

    const route = (i: number) => routes[i] ?? `${n.seen}.unused${i}`;

    @Controller()
    class Busy {
      @MessagePattern(n.echo)
      async echo(data: unknown) {
        await slow();

        return { echoed: data };
      }
      @EventPattern(route(0))
      e0() {
        return slow();
      }
      @EventPattern(route(1))
      e1() {
        return slow();
      }
      @EventPattern(route(2))
      e2() {
        return slow();
      }
      @EventPattern(route(3))
      e3() {
        return slow();
      }
      @EventPattern(route(4))
      e4() {
        return slow();
      }
    }
    @Module({ controllers: [Busy] })
    class BusyModule {}
    const app = await Bunavel.createMicroservice(BusyModule, {
      transport: Transport.REDIS,
      wire: 'native',
      options: { url: REDIS_URL, streams: { prefix: n.prefix, block: 200, ...streams } },
      ...extra,
    } as MicroserviceOptions);
    const logs = captureLogs();

    app.logger = logs.logger;
    opened.push(app);
    await app.listen();

    return { app, logs, track };
  }

  test('count is a ceiling across every stream, not per stream', async () => {
    const n = names();
    const routes = [0, 1, 2, 3, 4].map((i) => `${n.seen}${i}`);
    const { track } = await busyServer(n, routes, 300, { count: 2 });
    const c = client(n);

    await c.emit(routes[0]!, 'a');
    await c.emit(routes[1]!, 'b');
    await until(() => track.now === 2, 3000);

    // While both run, every stream fills up.
    for (const route of routes) for (let i = 0; i < 4; i++) await c.emit(route, i);

    await until(() => track.runs === 22, 10_000);
    expect(track.most).toBe(2);
  }, 15_000);

  test('with count 1, a request on one pattern while the others are idle is answered at once', async () => {
    const n = names();
    const routes = [0, 1, 2, 3].map((i) => `${n.seen}${i}`);

    await busyServer(n, routes, 0, { count: 1, block: 1500 });
    const c = client(n);

    await c.connect();
    // Let the server settle into its blocking read.
    await Bun.sleep(300);
    const began = performance.now();

    expect(await c.send(n.echo, 'now')).toEqual({ echoed: 'now' });
    expect(performance.now() - began).toBeLessThan(500);
  });

  test('entries held past `count` are not claimed and run twice', async () => {
    const n = names();
    const routes = [0, 1, 2].map((i) => `${n.seen}${i}`);
    const { track, logs } = await busyServer(n, routes, 400, {
      count: 1,
      claimIdle: 150,
      claimInterval: 100,
    });
    const c = client(n);

    await c.emit(routes[0]!, 'first');
    await until(() => track.now === 1, 3000);

    // While it runs, one entry lands on each stream: the next read brings all three.
    for (const route of routes) await c.emit(route, 'next');

    await until(() => track.runs === 4, 5000);
    await Bun.sleep(300);
    expect(track.runs).toBe(4);
    expect(logs.warnings.filter((w) => w.includes('pending too long'))).toEqual([]);
  }, 10_000);

  test('an idle server closes at once, not after its blocking read', async () => {
    const n = names();
    const { app } = await busyServer(n, [], 0, { block: 5000 });

    await Bun.sleep(300);
    const began = performance.now();

    await app.close();
    expect(performance.now() - began).toBeLessThan(1000);
  });

  test('a backlog on one stream does not starve a request on another', async () => {
    const n = names();
    const routes = [`${n.seen}0`];
    const { track } = await busyServer(n, routes, 100, { count: 2 });
    const c = client(n, 5000);

    for (let i = 0; i < 40; i++) await c.emit(routes[0]!, i);

    await until(() => track.now === 2, 3000);
    // The backlog takes 2 s at 2 at a time; the request is read in the next round.
    const began = performance.now();

    expect(await c.send(n.echo, 'cut in')).toEqual({ echoed: 'cut in' });
    expect(performance.now() - began).toBeLessThan(1000);
  }, 10_000);

  test('a server needs no command it did not need before (no XREAD)', async () => {
    const n = names();
    const raw = new RedisClient(REDIS_URL);

    opened.push({ close: async () => raw.close() });
    const user = `noxread${n.prefix.slice(-6)}`;

    await raw.send('ACL', ['SETUSER', user, 'on', '>pw', '~*', '&*', '+@all', '-xread']);

    try {
      const url = new URL(REDIS_URL!);

      url.username = user;
      url.password = 'pw';
      const app = await Bunavel.createMicroservice(module(n, 'a', [], []), {
        transport: Transport.REDIS,
        wire: 'native',
        options: { url: url.toString(), streams: { prefix: n.prefix, block: 100 } },
      } as MicroserviceOptions);
      const logs = captureLogs();

      app.logger = logs.logger;
      opened.push(app);
      await app.listen();
      // Idle for a few block periods, then a request.
      await Bun.sleep(400);
      expect(await client(n).send(n.echo, 'acl')).toEqual({ echoed: 'acl', by: 'a' });
      expect(logs.errors.map((e) => `${e.message} ${String(e.error)}`)).toEqual([]);
    } finally {
      await raw.send('ACL', ['DELUSER', user]);
    }
  });

  /** A Redis user with every permission but `denied`, its URL, and its connections. */
  async function limitedUser(n: ReturnType<typeof names>, denied: string[]) {
    const raw = new RedisClient(REDIS_URL);

    opened.push({ close: async () => raw.close() });
    const user = `u${crypto.randomUUID().slice(0, 8)}${n.prefix.slice(-4)}`;

    await raw.send('ACL', ['SETUSER', user, 'on', '>pw', '~*', '&*', '+@all', ...denied]);
    opened.push({ close: async () => void (await raw.send('ACL', ['DELUSER', user])) });
    const url = new URL(REDIS_URL!);

    url.username = user;
    url.password = 'pw';
    const connections = async () =>
      String(await raw.send('CLIENT', ['LIST']))
        .split('\n')
        .filter((line) => line.includes(`user=${user} `));

    return { url: url.toString(), connections };
  }

  async function streamsApp(n: ReturnType<typeof names>, url: string, block = 100) {
    const app = await Bunavel.createMicroservice(module(n, 'a', [], []), {
      transport: Transport.REDIS,
      wire: 'native',
      options: { url, streams: { prefix: n.prefix, block } },
    } as MicroserviceOptions);
    const logs = captureLogs();

    app.logger = logs.logger;

    return { app, logs };
  }

  test('a listen() that fails leaves no connection open', async () => {
    const n = names();
    // Refused before the reader exists (opening the reader itself can't fail).
    const noGroup = await limitedUser(n, ['-xgroup']);

    await expect((await streamsApp(n, noGroup.url)).app.listen()).rejects.toThrow(/NOPERM|xgroup/i);
    await Bun.sleep(200);
    expect(await noGroup.connections()).toEqual([]);
  });

  test('without the `client` permission a server still runs, and closes at once', async () => {
    const n = names();
    const user = await limitedUser(n, ['-client']);
    const { app } = await streamsApp(n, user.url, 5000);

    await app.listen();
    expect(await client(n).send(n.echo, 'no client')).toEqual({ echoed: 'no client', by: 'a' });
    await Bun.sleep(200);
    const began = performance.now();

    await app.close();
    expect(performance.now() - began).toBeLessThan(1000);
    await Bun.sleep(100);
    expect(await user.connections()).toEqual([]);
  });

  test('after its reader reconnects, close() still ends the blocked read at once', async () => {
    const n = names();
    const { app } = await streamsApp(n, REDIS_URL!, 5000);

    opened.push(app);
    await app.listen();
    const reader = (app.transport as unknown as { reader: { clientId?: string } }).reader;
    const first = reader.clientId!;
    const raw = new RedisClient(REDIS_URL);

    opened.push({ close: async () => raw.close() });
    await raw.send('CLIENT', ['KILL', 'ID', first]);
    await poll(async () => reader.clientId !== undefined && reader.clientId !== first);
    // Back in its blocking read, under the new id.
    await Bun.sleep(300);
    const began = performance.now();

    await app.close();
    expect(performance.now() - began).toBeLessThan(1000);
  }, 10_000);

  test('a stream whose key was deleted gets its group again, and is read on', async () => {
    const n = names();
    const seen: Seen = [];
    const app = await Bunavel.createMicroservice(module(n, 'a', seen, []), {
      transport: Transport.REDIS,
      wire: 'native',
      options: { url: REDIS_URL, streams: { prefix: n.prefix, block: 100 } },
    } as MicroserviceOptions);
    const logs = captureLogs();

    app.logger = logs.logger;
    opened.push(app);
    await app.listen();
    const raw = new RedisClient(REDIS_URL);

    opened.push({ close: async () => raw.close() });
    await raw.send('DEL', [`${n.prefix}:{${n.seen}}:in`]);
    await poll(async () => logs.warnings.some((w) => w.includes('made it again')));
    await client(n).emit(n.seen, 'after');
    await until(() => seen.length === 1, 3000);
    expect(seen).toEqual([{ server: 'a', data: 'after' }]);
  });

  test("entries added after a stream's key was deleted are all delivered once its group is back", async () => {
    const n = names();
    const seen: Seen = [];
    const app = await Bunavel.createMicroservice(module(n, 'a', seen, []), {
      transport: Transport.REDIS,
      wire: 'native',
      options: { url: REDIS_URL, streams: { prefix: n.prefix, block: 100 } },
    } as MicroserviceOptions);

    app.logger = captureLogs().logger;
    opened.push(app);
    await app.listen();
    const c = client(n);

    await c.emit(n.seen, 'before');
    await until(() => seen.length === 1, 3000);
    const raw = new RedisClient(REDIS_URL);

    opened.push({ close: async () => raw.close() });
    await raw.send('DEL', [`${n.prefix}:{${n.seen}}:in`]);
    // Added before the server finds its group gone.
    await c.emit(n.seen, 'gap 1');
    await c.emit(n.seen, 'gap 2');
    // Generous: on a loaded full run the recovery read can take a few block periods.
    await until(() => seen.length === 3, 10_000);
    expect(seen.map((s) => s.data)).toEqual(['before', 'gap 1', 'gap 2']);
  }, 15_000);

  test('stopping runs held entries only as far as the free slots go; the next pass anywhere takes the rest', async () => {
    const n = names();
    const routes = [0, 1, 2].map((i) => `${n.seen}${i}`);
    const { app, track } = await busyServer(n, routes, 400, { count: 2 });
    const c = client(n);

    // Two running, started apart, so they end apart.
    await c.emit(routes[0]!, 'a');
    await until(() => track.now === 1, 3000);
    await Bun.sleep(150);
    await c.emit(routes[0]!, 'b');
    await until(() => track.now === 2, 3000);

    // One lands on each stream: when the first ends, a read brings three for one free slot.
    for (const route of routes) await c.emit(route, 'next');

    await until(() => track.runs === 3, 3000);
    await app.close();
    expect(track.runs).toBe(3);
    const raw = new RedisClient(REDIS_URL);

    opened.push({ close: async () => raw.close() });
    let pending = 0;

    for (const route of routes)
      pending += (
        (await raw.send('XPENDING', [`${n.prefix}:{${route}}:in`, 'bunavel'])) as [number]
      )[0];

    // Unacked, for another server to reclaim...
    expect(pending).toBe(2);
    // ...on its next pass, not one claimIdle from now.
    const { track: other } = await busyServer(n, routes, 0, {
      claimIdle: 5000,
      claimInterval: 300,
    });
    const began = performance.now();

    await until(() => other.runs === 2, 3000);
    expect(performance.now() - began).toBeLessThan(1500);
  }, 15_000);

  test('a request read just as the server drains is run, not refused', async () => {
    const n = names();
    const { app } = await busyServer(n, [], 50);

    type Read = (budget: number) => Promise<unknown[]>;
    const transport = app.transport as unknown as { reader: { read: Read } };
    const held = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();

    // The read that brings the request holds it until the server is draining.
    const hold =
      (inner: Read): Read =>
      async (budget) => {
        const got = await inner(budget);

        if (got.length > 0) {
          held.resolve();
          await release.promise;
        }

        return got;
      };

    const { reader } = transport;

    reader.read = hold(reader.read.bind(reader));
    const reply = Promise.resolve(client(n).send(n.echo, 'late'));

    await held.promise;
    const closing = app.close();

    await Bun.sleep(50);
    release.resolve();
    expect(await reply).toEqual({ echoed: 'late' });
    await closing;
  });

  test('a subscriber reconnect fails requests a server was given, and spares unread ones', async () => {
    const n = names();
    const raw = new RedisClient(REDIS_URL);

    opened.push({ close: async () => raw.close() });
    const key = `${n.prefix}:{${n.echo}}:in`;

    // A group no server reads: requests wait in the stream.
    await raw.send('XGROUP', ['CREATE', key, 'bunavel', '$', 'MKSTREAM']);
    const before = await subscriberIds(raw);
    const c = client(n, 0);

    await c.connect();
    const mine = await newSubscriber(raw, before);
    const given = Promise.resolve(c.send(n.echo, 'given')).catch((e: unknown) => e);

    await poll(async () => Number(await raw.send('XLEN', [key])) === 1);
    // A server (that then died) was given the first.
    await raw.send('XREADGROUP', ['GROUP', 'bunavel', 'dead', 'COUNT', '1', 'STREAMS', key, '>']);
    let unreadSettled = false;

    void Promise.resolve(c.send(n.echo, 'unread')).then(
      () => (unreadSettled = true),
      () => (unreadSettled = true),
    );
    await poll(async () => Number(await raw.send('XLEN', [key])) === 2);
    // Only this client's subscriber connection drops; its command connection stays.
    await raw.send('CLIENT', ['KILL', 'ID', mine]);
    const outcome = await Promise.race([given, Bun.sleep(3000).then(() => 'still waiting')]);

    expect(String(outcome)).toContain('the reply may have been missed');
    // The unread one still runs once a server reads it, and its reply comes: it waits.
    await Bun.sleep(300);
    expect(unreadSettled).toBe(false);
  });

  test('a subscriber reconnect decides which requests to fail only once it is subscribed again', async () => {
    const n = names();
    const raw = new RedisClient(REDIS_URL);

    opened.push({ close: async () => raw.close() });
    const key = `${n.prefix}:{${n.echo}}:in`;

    await raw.send('XGROUP', ['CREATE', key, 'bunavel', '$', 'MKSTREAM']);
    const before = await subscriberIds(raw);
    const transport = new RedisStreamsClientTransport(
      { url: REDIS_URL, streams: { prefix: n.prefix } },
      undefined,
      { wire: 'native' },
    );

    opened.push(transport);
    await transport.connect();
    const mine = await newSubscriber(raw, before);
    const failures: Error[] = [];

    transport.send(
      { pattern: n.echo, data: 'given', id: crypto.randomUUID() },
      { packet: () => {}, fail: (e) => failures.push(e) },
      {},
    );
    await poll(async () => Number(await raw.send('XLEN', [key])) === 1);
    await raw.send('XREADGROUP', ['GROUP', 'bunavel', 'dead', 'COUNT', '1', 'STREAMS', key, '>']);
    // The re-subscribe doesn't land yet.
    const { pubsub } = (transport as unknown as { conn: { pubsub: { ready(): Promise<void> } } })
      .conn;
    const ready = pubsub.ready.bind(pubsub);
    const resubscribed = Promise.withResolvers<void>();

    pubsub.ready = () => resubscribed.promise.then(ready);
    await raw.send('CLIENT', ['KILL', 'ID', mine]);
    await Bun.sleep(300);
    expect(failures).toEqual([]);
    resubscribed.resolve();
    await until(() => failures.length === 1, 3000);
    expect(String(failures[0])).toContain('the reply may have been missed');
  });

  test('a subscriber reconnect fails an unread request whose entry is gone', async () => {
    const n = names();
    const raw = new RedisClient(REDIS_URL);

    opened.push({ close: async () => raw.close() });
    const key = `${n.prefix}:{${n.echo}}:in`;

    await raw.send('XGROUP', ['CREATE', key, 'bunavel', '$', 'MKSTREAM']);
    const before = await subscriberIds(raw);
    const c = client(n, 0);

    await c.connect();
    const mine = await newSubscriber(raw, before);
    const reply = Promise.resolve(c.send(n.echo, 'lost')).catch((e: unknown) => e);

    await poll(async () => Number(await raw.send('XLEN', [key])) === 1);
    // As after a restart without persistence: the entry is gone, nothing will answer.
    const added = (await raw.send('XRANGE', [key, '-', '+'])) as Array<[string, unknown]>;

    await raw.send('XDEL', [key, added[0]![0]]);
    await raw.send('CLIENT', ['KILL', 'ID', mine]);
    const outcome = await Promise.race([reply, Bun.sleep(3000).then(() => 'still waiting')]);

    expect(String(outcome)).toContain('the reply may have been missed');
  });

  test('a reply after close is dropped silently', async () => {
    const n = names();
    const { app, logs, track } = await busyServer(n, [], 300, {}, { drainTimeout: 50 });
    const reply = Promise.resolve(client(n).send(n.echo, 'too late')).catch(() => {});

    await until(() => track.now === 1, 3000);
    await app.close();
    await Bun.sleep(400);
    expect(logs.errors.map((e) => `${e.message} ${String(e.error)}`)).toEqual([]);
    await reply;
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

describe("Redis's clock", () => {
  test('a first TIME that fails for another reason is tried again soon', async () => {
    let asked = 0;
    const fake = {
      send: async () => {
        if (++asked === 1) throw new Error('Connection closed');

        return [String(Math.floor(Date.now() / 1000)), '0'];
      },
    } as never;
    const clock = new RedisClock(() => fake);

    await clock.sync().catch(() => {});
    clock.now();
    await Bun.sleep(0);
    expect(asked).toBe(1);
    await Bun.sleep(1100);
    clock.now();
    await Bun.sleep(0);
    expect(asked).toBe(2);
  });

  test('an unreadable TIME reply backs off too', async () => {
    let asked = 0;
    const fake = {
      send: async () => {
        asked++;

        return ['not', 'a time'];
      },
    } as never;
    const clock = new RedisClock(() => fake);

    await clock.sync().catch(() => {});

    for (let i = 0; i < 10; i++) {
      clock.now();
      await Bun.sleep(0);
    }

    expect(asked).toBe(1);
  });

  test('a refused TIME is tried again once per interval, not on every request', async () => {
    let asked = 0;
    const fake = {
      send: async () => {
        asked++;
        throw new Error('NOPERM this user has no permissions to run the time command');
      },
    } as never;
    const clock = new RedisClock(() => fake);

    await clock.sync().catch(() => {});

    for (let i = 0; i < 20; i++) {
      clock.now();
      await Bun.sleep(0);
    }

    expect(asked).toBe(1);
  });
});

describe('streams reader', () => {
  /** A fake reader connection: `streams` maps a key to its new entries. */
  function fake(streams: Record<string, Array<[string, string[]]>>) {
    const sent: Array<{ keys: string[]; count: number; block: boolean }> = [];
    const other: string[] = [];
    const conn = {
      onconnect: null as unknown,
      onclose: null as unknown,
      send: async (command: string, args: string[]): Promise<unknown> => {
        if (command !== 'XREADGROUP') {
          other.push(`${command} ${args[0]}`);

          return command === 'CLIENT' ? 7 : 'OK';
        }

        const at = args.indexOf('STREAMS');
        const keys = args.slice(at + 1, at + 1 + (args.length - at - 1) / 2);
        const count = Number(args[args.indexOf('COUNT') + 1]);

        sent.push({ keys, count, block: args.includes('BLOCK') });
        const out: Record<string, Array<[string, string[]]>> = {};

        for (const key of keys) {
          const taken = (streams[key] ?? []).splice(0, count);

          if (taken.length) out[key] = taken;
        }

        return Object.keys(out).length ? out : null;
      },
      close: () => {},
    };

    return { client: conn, sent, other, streams };
  }

  const open = (conn: unknown, keys: string[], logger = captureLogs().logger, block = 100) => {
    const running = new RunningEntries();

    return StreamsReader.open(conn as never, () => undefined, {
      group: 'g',
      consumer: 'me',
      streams: keys.map((key) => ({ key, route: key })),
      block,
      running,
      logger,
    }).then((reader) => ({ reader, running }));
  };

  const entries = (key: string, n: number): Array<[string, string[]]> =>
    Array.from({ length: n }, (_, i) => [`${i + 1}-0`, ['k', key]]);
  const nogroup = (key: string) =>
    new Error(`NOGROUP No such key '${key}' or consumer group 'g' in XREADGROUP with GROUP option`);

  test('a hot stream drains at `free` per read once it is the only one giving entries', async () => {
    const f = fake({ hot: entries('hot', 40), b: [] });
    const { reader } = await open(f.client, ['hot', 'b']);
    let got = 0;

    while (got < 40) got += (await reader.read(8)).length;

    // First split across both streams, then the whole budget for the one that gave.
    expect(f.sent.map((c) => c.count)).toEqual([4, 8, 8, 8, 8, 8]);
  });

  test('streams turning busy together bring at most 2 × free', async () => {
    const keys = Array.from({ length: 10 }, (_, i) => `s${i}`);
    const f = fake({ s0: entries('s0', 200) });
    const { reader } = await open(f.client, keys);

    await reader.read(64);

    // Only s0 gave; now all ten have entries.
    for (const key of keys.slice(1)) f.streams[key] = entries(key, 200);

    reader.take(999);
    await reader.read(64);
    expect(f.sent.at(-1)!.count).toBe(12);
    expect(reader.holding + 64).toBeLessThanOrEqual(128);
  });

  test("a read whose connection dropped forgets the reader's id; close() then sends no UNBLOCK", async () => {
    const f = fake({ a: [] });
    let connected = true;
    const main: string[] = [];

    Object.defineProperty(f.client, 'connected', { get: () => connected });
    const send = f.client.send;

    f.client.send = async (command, args) => {
      if (command === 'XREADGROUP' && !connected) throw new Error('Connection closed');

      return send(command, args);
    };

    const reader = await StreamsReader.open(
      f.client as never,
      () =>
        ({
          send: async (...args: unknown[]) => void main.push(String(args[0])),
        }) as never,
      {
        group: 'g',
        consumer: 'me',
        streams: [{ key: 'a', route: 'a' }],
        block: 100,
        running: new RunningEntries(),
        logger: captureLogs().logger,
      },
    );

    expect((reader as unknown as { clientId?: string }).clientId).toBe('7');
    connected = false;
    await reader.read(1).catch(() => {});
    expect((reader as unknown as { clientId?: string }).clientId).toBeUndefined();
    reader.close();
    expect(main).toEqual([]);
  });

  test('with every stream busy, what a read brings stays near `free`', async () => {
    const keys = ['a', 'b', 'c', 'd'];
    const f = fake(Object.fromEntries(keys.map((k) => [k, entries(k, 20)])));
    const { reader } = await open(f.client, keys);

    expect(await reader.read(8)).toHaveLength(8);
    expect(reader.holding).toBe(0);
    reader.take(99);
    expect(await reader.read(8)).toHaveLength(8);
    expect(f.sent.map((c) => c.count)).toEqual([2, 2]);
  });

  test('what a read brings past `free` is held, interleaved by stream, and kept from claims', async () => {
    const f = fake({ a: entries('a', 3), b: entries('b', 3), c: entries('c', 3) });
    const { reader, running } = await open(f.client, ['a', 'b', 'c']);

    expect((await reader.read(2)).map((e) => e.key)).toEqual(['a', 'b']);
    expect(reader.holding).toBe(1);
    expect(reader.take(4).map((e) => e.key)).toEqual(['c']);
    // Each is running (pending here): the reclaimer refreshes them, nobody claims them.
    expect(running.of('a')).toEqual(['1-0']);
  });

  test('a read blocks only after one that brought nothing', async () => {
    const f = fake({ a: entries('a', 1) });
    const { reader } = await open(f.client, ['a']);

    await reader.read(4);
    await reader.read(4);
    await reader.read(4);
    expect(f.sent.map((c) => c.block)).toEqual([false, false, true]);
  });

  test('a stream whose group is gone gets it again, and is read on', async () => {
    const logs = captureLogs();
    const f = fake({ a: entries('a', 2), gone: [] });
    const send = f.client.send;
    let lost = true;

    f.client.send = async (command, args) => {
      if (command === 'XREADGROUP' && args.includes('gone') && lost) throw nogroup('gone');

      if (command === 'XGROUP') lost = false;

      return send(command, args);
    };

    const { reader } = await open(f.client, ['a', 'gone'], logs.logger);

    expect(await reader.read(4)).toEqual([]);
    expect(f.other).toContain('XGROUP CREATE');
    expect(logs.warnings[0]).toContain('made it again');
    expect((await reader.read(4)).map((e) => e.id)).toEqual(['1-0', '2-0']);
  });

  test('close() ends the wait of a reader whose every stream is left out', async () => {
    const logs = captureLogs();
    const f = fake({ gone: [] });

    f.client.send = async (command) => {
      if (command === 'CLIENT') return 7;

      if (command === 'XGROUP') throw new Error('NOPERM no xgroup');

      throw nogroup('gone');
    };

    const { reader } = await open(f.client, ['gone'], logs.logger, 5000);

    await reader.read(1);
    expect(logs.warnings[0]).toContain('nor make its group again');
    const waiting = reader.read(1);

    await Bun.sleep(20);
    const began = performance.now();

    reader.close();
    await waiting;
    expect(performance.now() - began).toBeLessThan(200);
  });
});
