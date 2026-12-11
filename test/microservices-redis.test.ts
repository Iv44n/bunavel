import { afterEach, describe, expect, test } from 'bun:test';
import { RedisClient } from 'bun';
import { Bunavel, Controller, Module, type Application } from 'bunavel';
import {
  ClientsModule,
  EventPattern,
  MessagePattern,
  RedisContext,
  RpcConnectionError,
  RpcException,
  RpcTimeoutError,
  Transport,
  createClient,
  type ClientProxy,
  type MicroserviceApplication,
} from 'bunavel/microservices';
import { RedisClientTransport } from 'bunavel/microservices/redis';
import { RedisModule } from 'bunavel/redis';
import { captureLogs, until } from './fixtures/microservices-helpers';

const REDIS_URL = process.env.TEST_REDIS_URL;

if (process.env.TEST_REQUIRE_SERVICES && !REDIS_URL)
  throw new Error('TEST_REDIS_URL is required when TEST_REQUIRE_SERVICES is set');

// Channels are per test run, so parallel runs against one Redis don't cross.
const ns = `ms${crypto.randomUUID().slice(0, 8)}`;
const p = (name: string) => `${ns}.${name}`;
const events: unknown[] = [];

@Controller()
class Math {
  @MessagePattern(p('sum'))
  sum(data: number[], ctx: RedisContext) {
    return { sum: data.reduce((a, b) => a + b, 0), channel: ctx.getChannel() };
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

async function startRedis(root = MathModule): Promise<MicroserviceApplication> {
  const app = await Bunavel.createMicroservice(root, {
    transport: Transport.REDIS,
    options: { url: REDIS_URL },
  });

  app.logger = captureLogs().logger;
  opened.push(app);
  await app.listen();

  return app;
}

/**
 * Drops the connection a Redis client transport publishes on (Bun reconnects it), by its
 * CLIENT ID: a server-wide CLIENT KILL would cut every other suite on a shared Redis.
 */
async function killOwnConnection(transport: RedisClientTransport): Promise<void> {
  // The transport's own connection: test-only access to a private field.
  const conn = (transport as unknown as { conn?: { client: RedisClient } }).conn;

  if (!conn) throw new Error('the client is not connected');

  const id = await conn.client.send('CLIENT', ['ID']);
  const admin = new RedisClient(REDIS_URL);

  try {
    await admin.send('CLIENT', ['KILL', 'ID', String(id)]);
  } finally {
    admin.close();
  }
}

/** The ids of the connections subscribed to a channel. */
async function subscriberIds(admin: RedisClient): Promise<string[]> {
  const list = String(await admin.send('CLIENT', ['LIST']));

  return list
    .split('\n')
    .filter((line) => / sub=[1-9]/.test(line))
    .map((line) => /id=(\d+)/.exec(line)![1]!);
}

function redisClient(timeout?: number): ClientProxy {
  const client = createClient({ transport: Transport.REDIS, options: { url: REDIS_URL }, timeout });

  opened.push(client);

  return client;
}

describe.skipIf(!REDIS_URL)('Redis transport', () => {
  test('request–response, object patterns, streams, errors and events', async () => {
    await startRedis();
    const client = redisClient();

    expect(await client.send(p('sum'), [1, 2, 3])).toEqual({ sum: 6, channel: p('sum') });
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

  test('replies travel on <pattern>.reply as reply packets', async () => {
    await startRedis();
    const sub = new RedisClient(REDIS_URL);
    const pub = new RedisClient(REDIS_URL);
    const replies: unknown[] = [];

    await sub.subscribe(`${p('sum')}.reply`, (message) => replies.push(JSON.parse(message)));
    await pub.publish(p('sum'), JSON.stringify({ pattern: p('sum'), data: [2, 2], id: 'wire-1' }));
    await until(() => replies.length === 1);
    expect(replies[0]).toStrictEqual({
      response: { sum: 4, channel: p('sum') },
      isDisposed: true,
      id: 'wire-1',
    });
    sub.close();
    pub.close();
  });

  test('200 parallel requests from two clients are matched by id', async () => {
    await startRedis();
    const a = redisClient();
    const b = redisClient();
    const all = await Promise.all(
      Array.from({ length: 200 }, (_, i) =>
        (i % 2 ? a : b).send<{ sum: number }>(p('sum'), [i, 1]).toPromise(),
      ),
    );

    expect(all.map((r) => r.sum)).toEqual(Array.from({ length: 200 }, (_, i) => i + 1));
  });

  test('no server: send() times out', async () => {
    const client = redisClient(100);
    const error = await client
      .send(p('nobody'), null)
      .toPromise()
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(RpcTimeoutError);
  });

  test('close() drains a handler in flight, and its reply is still published', async () => {
    const app = await startRedis();
    const client = redisClient();
    const pending = client.send(p('slow'), 100).toPromise();

    await Bun.sleep(30);
    await app.close();
    expect(await pending).toBe(100);
  });

  test('reuses a RedisModule connection with `connection`', async () => {
    @Module({
      imports: [
        RedisModule.forRoot({ url: REDIS_URL }),
        MathModule,
        ClientsModule.register([
          {
            name: 'MATH',
            transport: Transport.REDIS,
            options: { connection: 'default' },
          },
        ]),
      ],
    })
    class AppModule {}
    const app: Application = await Bunavel.create(AppModule);

    opened.push(app);
    const ms = app.connectMicroservice({
      transport: Transport.REDIS,
      options: { connection: 'default' },
    });

    ms.logger = captureLogs().logger;
    await app.startAllMicroservices();
    const client = app.get(ClientsModule.token('MATH'));

    expect(await client.send(p('sum'), [5])).toEqual({ sum: 5, channel: p('sum') });
  });

  test('an unreachable Redis fails the request with RpcConnectionError', async () => {
    const client = createClient({
      transport: Transport.REDIS,
      options: { url: 'redis://127.0.0.1:1', autoReconnect: false, connectionTimeout: 200 },
      timeout: 2000,
    });

    opened.push(client);
    const error = await client
      .send(p('sum'), [1])
      .toPromise()
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(RpcConnectionError);
  });

  test('connect() and `connected` reflect the Redis connection', async () => {
    const dead = createClient({
      transport: Transport.REDIS,
      options: { url: 'redis://127.0.0.1:1', autoReconnect: false, connectionTimeout: 200 },
    });

    opened.push(dead);
    expect(await dead.connect().catch((e: unknown) => e)).toBeInstanceOf(RpcConnectionError);
    expect(dead.connected).toBe(false);
    const live = redisClient();

    expect(live.connected).toBe(false);
    await live.connect();
    expect(live.connected).toBe(true);
  });

  test('close() on a borrowed connection unsubscribes its reply channels', async () => {
    @Module({
      imports: [
        RedisModule.forRoot({ url: REDIS_URL }),
        ClientsModule.register([
          { name: 'MATH', transport: Transport.REDIS, options: { connection: 'default' } },
        ]),
      ],
    })
    class AppModule {}
    await startRedis();
    const app: Application = await Bunavel.create(AppModule);

    opened.push(app);
    await app.init();
    const client = app.get(ClientsModule.token('MATH'));

    expect(await client.send(p('sum'), [1, 2])).toEqual({ sum: 3, channel: p('sum') });
    const probe = new RedisClient(REDIS_URL);
    const subscribers = async () =>
      ((await probe.send('PUBSUB', ['NUMSUB', `${p('sum')}.reply`])) as [string, number])[1];

    try {
      expect(await subscribers()).toBe(1);
      await client.close();
      expect(await subscribers()).toBe(0);
    } finally {
      probe.close();
    }
  });

  test("requests in flight fail when the client's subscriber reconnects", async () => {
    await startRedis();
    const admin = new RedisClient(REDIS_URL);

    opened.push({ close: async () => admin.close() });
    const before = await subscriberIds(admin);
    const transport = new RedisClientTransport({ url: REDIS_URL });
    const client = createClient({ customClass: () => transport, timeout: 10_000 });

    opened.push(client);
    await client.connect();
    const pending = client
      .send(p('slow'), 2000)
      .toPromise()
      .catch((e: unknown) => e);

    await Bun.sleep(100);
    // Only this client's subscriber (replies come there): other suites share this Redis.
    let mine: string[] = [];

    // Polled: the subscriber connection may take a moment to show.
    for (let i = 0; i < 100 && mine.length !== 1; i++) {
      mine = (await subscriberIds(admin)).filter((id) => !before.includes(id));

      if (mine.length !== 1) await Bun.sleep(20);
    }

    expect(mine).toHaveLength(1);
    await admin.send('CLIENT', ['KILL', 'ID', mine[0]!]);
    const error = await pending;

    expect(error).toBeInstanceOf(RpcConnectionError);
    expect((error as Error).message).toContain('The Redis connection was lost');
  });

  test('a drop of the connection it publishes on alone leaves requests in flight answered', async () => {
    await startRedis();
    const transport = new RedisClientTransport({ url: REDIS_URL });
    const client = createClient({ customClass: () => transport, timeout: 10_000 });

    opened.push(client);
    await client.connect();
    const pending = client.send(p('slow'), 500).toPromise();

    await Bun.sleep(100);
    await killOwnConnection(transport);
    expect(await pending).toBe(500);
  });
});

// A Redis of its own, to kill and restart.
const redisServer = Bun.which('redis-server');

describe.skipIf(!redisServer)('Redis transport across an outage', () => {
  test('requests made while Redis is down are not failed, none runs twice, and most are answered', async () => {
    const port = 20_000 + globalThis.Math.floor(globalThis.Math.random() * 20_000);
    const url = `redis://127.0.0.1:${port}`;
    const start = () =>
      Bun.spawn([redisServer!, '--port', `${port}`, '--bind', '127.0.0.1', '--save', ''], {
        stdout: 'ignore',
        stderr: 'ignore',
      });

    const ready = async () => {
      for (let i = 0; i < 100; i++) {
        const probe = new RedisClient(url, { autoReconnect: false, connectionTimeout: 200 });
        const up = await probe.ping().then(
          () => true,
          () => false,
        );

        probe.close();

        if (up) return;

        await Bun.sleep(50);
      }

      throw new Error('redis-server did not start');
    };

    let redis = start();
    const seen: string[] = [];

    @Controller()
    class Who {
      @MessagePattern(p('who'))
      who(tag: string) {
        seen.push(tag);

        return tag;
      }
    }
    @Module({ controllers: [Who] })
    class WhoModule {}

    try {
      await ready();
      const app = await Bunavel.createMicroservice(WhoModule, {
        transport: Transport.REDIS,
        options: { url },
      });

      app.logger = captureLogs().logger;
      opened.push(app);
      await app.listen();
      const client = createClient({
        transport: Transport.REDIS,
        options: { url },
        timeout: 2000,
      });

      opened.push(client);
      expect(await client.send(p('who'), 'warm')).toBe('warm');

      const timedOut = `failed:No reply to "${p('who')}" within 2000ms`;

      const resubscribed = async () => {
        const admin = new RedisClient(url);

        try {
          for (let i = 0; ; i++) {
            const reply = (await admin.send('PUBSUB', ['NUMSUB', p('who')])) as [string, number];

            if (reply[1] > 0) return;

            if (i === 200) throw new Error('the server did not resubscribe');

            await Bun.sleep(25);
          }
        } finally {
          admin.close();
        }
      };

      // An outage: up to 6, until one where every request made during it is answered.
      let fullyAnswered = false;

      for (let outage = 0; outage < 6 && !fullyAnswered; outage++) {
        redis.kill('SIGKILL');
        await redis.exited;
        // Once Bun has seen the drop it queues commands; before that, a write to the dead
        // socket fails with "Connection closed", and nothing was sent.
        await until(() => !client.connected);
        seen.length = 0;
        const tags = ['a', 'b', 'c', 'd', 'e'].map((t) => `${outage}${t}`);
        const during = tags.map((tag) =>
          client
            .send(p('who'), tag)
            .toPromise()
            .then(
              (value) => `ok:${String(value)}`,
              (error: Error) => `failed:${error.message}`,
            ),
        );

        await Bun.sleep(300);
        redis = start();
        // None fails with a connection error (a retry would run it twice). One published
        // before the server resubscribed is lost and times out (see the deferred case in
        // microservices-edge-redis.test.ts).
        const results = await Promise.all(during);

        for (const [i, r] of results.entries()) expect([`ok:${tags[i]}`, timedOut]).toContain(r);

        expect(new Set(seen).size).toBe(seen.length);

        for (const r of results) if (r.startsWith('ok:')) expect(seen).toContain(r.slice(3));

        fullyAnswered = results.every((r) => r.startsWith('ok:'));
        await resubscribed();
      }

      expect(fullyAnswered).toBe(true);
      // Once the server is subscribed again, a new request is answered.
      expect(await client.send(p('who'), 'after')).toBe('after');
    } finally {
      redis.kill();
      await redis.exited;
    }
  }, 60_000);
});
