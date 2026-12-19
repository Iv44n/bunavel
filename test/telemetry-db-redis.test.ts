// Spans for commands through bunavel/redis's client (TEST_REDIS_URL): one per command, named
// by it, under the active span, with no arguments recorded.
import { afterEach, describe, expect, test } from 'bun:test';
import { RedisClient } from 'bun';
import { Redis, RedisModule, RedisPubSub, TracedRedisClient } from 'bunavel/redis';
import { SpanStatusCode, trace } from 'bunavel/telemetry';
import { closeApps, plainApp, spanApp } from './fixtures/db-spans';

const REDIS_URL = process.env.TEST_REDIS_URL;

if (process.env.TEST_REQUIRE_SERVICES && !REDIS_URL)
  throw new Error('TEST_REDIS_URL is required when TEST_REQUIRE_SERVICES is set');

afterEach(closeApps);

const key = (name: string) => `dbspans:${crypto.randomUUID()}:${name}`;

describe.skipIf(!REDIS_URL)('bunavel/redis spans (TEST_REDIS_URL)', () => {
  test('each command is a CLIENT span under the active span, without its arguments', async () => {
    const { app, clientSpans } = await spanApp([RedisModule.forRoot(REDIS_URL!)]);
    const redis = app.get(Redis);
    const k = key('user');
    let outer: string | undefined;

    expect(redis).toBeInstanceOf(TracedRedisClient);
    expect(redis).toBeInstanceOf(RedisClient);
    await trace.startActiveSpan('outer', async (span) => {
      outer = span?.spanId;
      await redis.set(k, 'secret-value');
      expect(await redis.get(k)).toBe('secret-value');
      await redis.send('HSET', [`${k}:h`, 'field', 'secret-field']);
      await redis.del(k, `${k}:h`);
    });
    const spans = await clientSpans();
    const url = new URL(REDIS_URL!);

    expect(spans.map((s) => s.name)).toEqual(['SET', 'GET', 'HSET', 'DEL']);

    for (const s of spans) {
      expect(s.parentSpanId).toBe(outer!);
      expect(s.attributes['db.system.name']).toBe('redis');
      expect(s.attributes['db.operation.name']).toBe(s.name);
      expect(s.attributes['server.address']).toBe(url.hostname);
      expect(s.attributes['server.port']).toBe(Number(url.port || 6379));
      expect(s.attributes['db.namespace']).toBe(/^\/(\d+)$/.exec(url.pathname)?.[1] ?? '0');
      expect(s.attributes['db.query.text']).toBeUndefined();
    }

    expect(JSON.stringify(spans)).not.toContain('secret');
  });

  test('a failing command ends ERROR with the Redis error prefix', async () => {
    const { app, clientSpans } = await spanApp([RedisModule.forRoot(REDIS_URL!)]);
    const redis = app.get(Redis);
    const k = key('list');

    await trace.startActiveSpan('outer', async () => {
      await redis.set(k, 'a string');
      await expect(redis.lpush(k, 'x')).rejects.toThrow(/WRONGTYPE/);
      await redis.del(k);
    });
    const failed = (await clientSpans()).find((s) => s.name === 'LPUSH')!;

    expect(failed.status.code).toBe(SpanStatusCode.ERROR);
    expect(failed.attributes['db.response.status_code']).toBe('WRONGTYPE');
  });

  test('a refused command records no message (Redis quotes arguments) unless errorMessages', async () => {
    const quiet = await spanApp([RedisModule.forRoot(REDIS_URL!)]);

    await trace.startActiveSpan('outer', async () => {
      await expect(quiet.app.get(Redis).send('NOPE', ['s3cret-token'])).rejects.toThrow();
    });
    const [q] = await quiet.clientSpans();

    expect(q!.status.message).toBe('ERR');
    expect(q!.attributes['db.response.status_code']).toBe('ERR');
    expect(JSON.stringify(q)).not.toContain('s3cret-token');

    const loud = await spanApp([RedisModule.forRoot(REDIS_URL!)], {
      instrument: { redis: { errorMessages: true } },
    });

    await trace.startActiveSpan('outer', async () => {
      await expect(loud.app.get(Redis).send('NOPE', ['s3cret-token'])).rejects.toThrow();
    });
    const [l] = await loud.clientSpans();

    expect(l!.status.message).toContain('s3cret-token');
  });

  test('after SELECT, db.namespace is the database selected', async () => {
    const { app, clientSpans } = await spanApp([RedisModule.forRoot(REDIS_URL!)]);
    const redis = app.get(Redis);

    await trace.startActiveSpan('outer', async () => {
      // On the client at runtime, not in its types.
      await (redis as unknown as { select(index: number): Promise<unknown> }).select(3);
      await redis.ping();
      await redis.send('SELECT', ['0']);
      await redis.ping();
    });
    const spans = await clientSpans();

    expect(spans.map((s) => [s.name, s.attributes['db.namespace']])).toEqual([
      ['SELECT', '0'],
      ['PING', '3'],
      ['SELECT', '3'],
      ['PING', '0'],
    ]);
  });

  test('a SELECT inside MULTI applies at EXEC, and not after DISCARD', async () => {
    const { app, clientSpans } = await spanApp([RedisModule.forRoot(REDIS_URL!)]);
    const redis = app.get(Redis);

    await trace.startActiveSpan('outer', async () => {
      await redis.send('MULTI', []);
      await redis.send('SELECT', ['2']);
      await redis.send('PING', []);
      await redis.send('DISCARD', []);
      await redis.ping();
      await redis.send('MULTI', []);
      await redis.send('SELECT', ['2']);
      await redis.send('PING', []);
      await redis.send('EXEC', []);
      await redis.ping();
    });
    const pings = (await clientSpans()).filter((s) => s.name === 'PING');
    const initial = /^\/(\d+)$/.exec(new URL(REDIS_URL!).pathname)?.[1] ?? '0';

    expect(pings.map((s) => s.attributes['db.namespace'])).toEqual([
      initial,
      initial,
      initial,
      '2',
    ]);
  });

  test('a reconnect is on the selected database again, and on the URL’s after RESET', async () => {
    const { app, clientSpans } = await spanApp([RedisModule.forRoot(REDIS_URL!)]);
    const redis = app.get(Redis);
    const killer = new RedisClient(REDIS_URL!);
    let connects = 0;

    const until = async (done: () => boolean) => {
      for (let waited = 0; !done() && waited < 5000; waited += 10) await Bun.sleep(10);

      expect(done()).toBe(true);
    };

    // Only the app client's connection is dropped, by its id; Bun reconnects at once
    // (onconnect), its onclose is for a client that stays closed.
    const drop = async () => {
      const before = connects;
      const id = await redis.send('CLIENT', ['ID']);

      await killer.send('CLIENT', ['KILL', 'ID', String(id)]);
      await until(() => connects > before);
    };

    // The database the server says the connection is on.
    const db = async () => /\bdb=(\d+)/.exec(String(await redis.send('CLIENT', ['INFO'])))?.[1];
    const seen: (string | undefined)[] = [];

    redis.onconnect = () => void connects++;

    redis.onclose = () => {};

    await trace.startActiveSpan('outer', async () => {
      await (redis as unknown as { select(index: number): Promise<unknown> }).select(5);
      await redis.ping();
      await drop();
      await redis.ping();
      seen.push(await db());
      await redis.send('RESET', []);
      await drop();
      await redis.ping();
      seen.push(await db());
    });
    killer.close();
    const pings = (await clientSpans()).filter((s) => s.name === 'PING');
    const initial = /^\/(\d+)$/.exec(new URL(REDIS_URL!).pathname)?.[1] ?? '0';

    // Bun selects database 5 again on the new connection, and forgets it at RESET.
    expect(seen).toEqual(['5', initial]);
    expect(pings.map((s) => s.attributes['db.namespace'])).toEqual(['5', '5', initial]);
    // The app's own handlers still run, and read back as set.
    expect(typeof redis.onconnect).toBe('function');
    expect(typeof redis.onclose).toBe('function');
  });

  test('commands outside a traced call, and with instrument.redis: false, make no spans', async () => {
    const outside = await spanApp([RedisModule.forRoot(REDIS_URL!)]);

    await outside.app.get(Redis).ping();
    expect(await outside.clientSpans()).toHaveLength(0);

    const off = await spanApp([RedisModule.forRoot(REDIS_URL!)], {
      instrument: { redis: false },
    });

    await trace.startActiveSpan('outer', () => off.app.get(Redis).ping());
    expect(await off.clientSpans()).toHaveLength(0);
  });

  test('publish is traced; the subscriber connection is not', async () => {
    const { app, clientSpans } = await spanApp([RedisModule.forRoot(REDIS_URL!)]);
    const pubsub = app.get(RedisPubSub);
    const channel = key('ch');
    const got = Promise.withResolvers<string>();

    await pubsub.subscribe(channel, (message) => got.resolve(message));
    await pubsub.ready();
    await trace.startActiveSpan('outer', () => app.get(Redis).publish(channel, 'hi'));
    expect(await got.promise).toBe('hi');
    expect((await clientSpans()).map((s) => s.name)).toEqual(['PUBLISH']);
  });

  test('without a tracer the client still works (forRootAsync too)', async () => {
    const app = await plainApp([
      RedisModule.forRootAsync({ useFactory: async () => ({ url: REDIS_URL! }) }),
    ]);
    const redis = app.get(Redis);
    const k = key('plain');

    await redis.set(k, '1');
    expect(await redis.get(k)).toBe('1');
    await redis.del(k);
  });
});
