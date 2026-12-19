import { afterEach, describe, expect, test } from 'bun:test';
import { RedisClient } from 'bun';
import {
  Bunavel,
  Injectable,
  InjectionToken,
  Module,
  Scope,
  inject,
  type Application,
} from 'bunavel';
import { OnRedisMessage, Redis, RedisModule, RedisPubSub, type PubSubLogger } from 'bunavel/redis';
import { redisProxy } from './fixtures/redis-proxy';

const REDIS_URL = process.env.TEST_REDIS_URL;

if (process.env.TEST_REQUIRE_SERVICES && !REDIS_URL)
  throw new Error('TEST_REDIS_URL is required when TEST_REQUIRE_SERVICES is set');

/** Captures pub/sub logs instead of printing them. */
function captureLogger() {
  const warnings: string[] = [];
  const errors: Array<{ message: string; error: unknown }> = [];
  const logger: PubSubLogger = {
    warn: (m) => warnings.push(m),
    error: (message, error) => errors.push({ message, error }),
  };

  return { logger, warnings, errors };
}

/** Poll until `fn` is true, or fail after `ms`. */
async function until(fn: () => boolean | Promise<boolean>, ms = 3000): Promise<void> {
  const end = Date.now() + ms;

  while (!(await fn())) {
    if (Date.now() > end) throw new Error('timed out waiting for condition');

    await Bun.sleep(10);
  }
}

class MissingListener {
  @OnRedisMessage('x', { connection: 'missing' })
  on() {}
}

describe('RedisPubSub without a server', () => {
  test('validates channels and handlers before connecting', async () => {
    const pubsub = new RedisPubSub('t', new RedisClient('redis://127.0.0.1:1') as Redis);

    await expect(pubsub.subscribe('', () => {})).rejects.toThrow(/non-empty string/);
    await expect(pubsub.subscribe([], () => {})).rejects.toThrow(/at least one channel/);
    // @ts-expect-error handler is required
    await expect(pubsub.subscribe('a', undefined)).rejects.toThrow(/handler must be a function/);
    await expect(pubsub.publishJson('a', undefined)).rejects.toThrow(/not JSON/);
    expect(pubsub.connected).toBe(false);
    expect(pubsub.channels).toEqual([]);
    expect(() => OnRedisMessage('')).toThrow(/non-empty string/);
  });

  test('subscribe() after close() rejects', async () => {
    const pubsub = new RedisPubSub('t', new RedisClient('redis://127.0.0.1:1') as Redis);

    await pubsub.close();
    await pubsub.close(); // idempotent
    await expect(pubsub.subscribe('a', () => {})).rejects.toThrow(/closed/);
  });

  test('a failed connection removes the handler and is retried by the next subscribe()', async () => {
    const client = new RedisClient('redis://127.0.0.1:1', {
      connectionTimeout: 200,
      maxRetries: 0,
      autoReconnect: false,
    }) as Redis;
    const pubsub = new RedisPubSub('t', client);

    await expect(pubsub.subscribe('a', () => {})).rejects.toThrow();
    expect(pubsub.channels).toEqual([]);
    await expect(pubsub.subscribe('a', () => {})).rejects.toThrow();
    await pubsub.close();
  });
});

describe.skipIf(!REDIS_URL)('RedisPubSub against a real Redis', () => {
  const apps: Application[] = [];
  const raw: RedisClient[] = [];

  afterEach(async () => {
    while (apps.length) await apps.pop()!.close();

    while (raw.length) raw.pop()!.close();
  });

  /** An app with RedisModule; returns the pubsub with captured logs. */
  async function setup(
    options: {
      url?: string;
      idleTimeout?: number;
      verifyConnection?: boolean;
      connectionTimeout?: number;
    } = {},
  ) {
    class Svc {
      redis = inject(Redis);
      pubsub = inject(RedisPubSub);
    }
    @Module({
      imports: [RedisModule.forRoot({ url: REDIS_URL!, ...options })],
      providers: [Svc],
    })
    class M {}
    const app = await Bunavel.create(M);

    apps.push(app);
    const svc = app.get(Svc);
    const logs = captureLogger();

    svc.pubsub.logger = logs.logger;

    return { app, ...svc, logs };
  }

  /** A separate admin connection for CLIENT/PUBSUB introspection. */
  async function admin(): Promise<RedisClient> {
    const c = new RedisClient(REDIS_URL!);

    await c.connect();
    raw.push(c);

    return c;
  }

  const unique = () => `bunavel-test:${crypto.randomUUID()}`;

  const numsub = async (adm: RedisClient, channel: string): Promise<number> => {
    const reply = (await adm.send('PUBSUB', ['NUMSUB', channel])) as [string, number];

    return reply[1];
  };

  test('publish/subscribe round trip, lazily opening the subscriber connection', async () => {
    const { pubsub } = await setup();
    const ch = unique();

    expect(pubsub.connected).toBe(false);
    const got: Array<[string, string]> = [];
    const off = await pubsub.subscribe(ch, (m, c) => void got.push([m, c]));

    expect(pubsub.connected).toBe(true);
    expect(pubsub.channels).toEqual([ch]);
    expect(await pubsub.publish(ch, 'hello')).toBe(1);
    await until(() => got.length === 1);
    expect(got).toEqual([['hello', ch]]);
    await off();
  });

  test('concurrent first subscribes share one subscriber connection', async () => {
    const { pubsub } = await setup();
    const adm = await admin();
    const [a, b] = [unique(), unique()];

    await Promise.all([pubsub.subscribe(a, () => {}), pubsub.subscribe(b, () => {})]);
    const clients = (await adm.send('CLIENT', ['LIST'])) as string;

    // Both channels on one connection: Redis reports sub=2 for it.
    expect(clients.split('\n').some((line) => line.includes(' sub=2 '))).toBe(true);
    expect(await numsub(adm, a)).toBe(1);
    expect(await numsub(adm, b)).toBe(1);
  });

  test('unsubscribe stops delivery and unsubscribes on Redis after the last handler', async () => {
    const { pubsub } = await setup();
    const adm = await admin();
    const ch = unique();
    const a: string[] = [];
    const b: string[] = [];
    const offA = await pubsub.subscribe(ch, (m) => void a.push(m));
    const offB = await pubsub.subscribe(ch, (m) => void b.push(m));

    expect(await numsub(adm, ch)).toBe(1); // one SUBSCRIBE for both handlers

    await offA();
    await offA(); // idempotent
    await pubsub.publish(ch, 'one');
    await until(() => b.length === 1);
    expect(a).toEqual([]);
    expect(await numsub(adm, ch)).toBe(1);

    await offB();
    expect(await numsub(adm, ch)).toBe(0);
    expect(pubsub.channels).toEqual([]);
    expect(await pubsub.publish(ch, 'two')).toBe(0);
  });

  test('multi-channel unsubscribe then subscribe again delivers on every channel', async () => {
    // Bun 1.4.5 mishandled multi-channel UNSUBSCRIBE/SUBSCRIBE replies, and no repro shows 1.5.0
    // fixed it: we still send one channel per command.
    const { pubsub } = await setup();
    const adm = await admin();
    const chans = Array.from({ length: 6 }, () => unique());
    const off = await pubsub.subscribe(chans, () => {});

    await off();

    for (const c of chans) expect(await numsub(adm, c)).toBe(0);

    const got: string[] = [];

    await pubsub.subscribe(chans, (_m, c) => void got.push(c));

    for (const c of chans) await adm.publish(c, 'x');

    await until(() => got.length >= chans.length);
    await Bun.sleep(30);
    expect(got.sort()).toEqual([...chans].sort());
  });

  test('multiple handlers, multi-channel subscriptions and the same function twice', async () => {
    const { pubsub } = await setup();
    const [x, y] = [unique(), unique()];
    const got: string[] = [];
    const fn = (m: string, c: string) => void got.push(`${c === x ? 'x' : 'y'}:${m}`);
    const off1 = await pubsub.subscribe([x, y], fn);
    const off2 = await pubsub.subscribe(x, fn);

    await pubsub.publish(x, '1');
    await pubsub.publish(y, '2');
    await until(() => got.length === 3);
    expect(got.sort()).toEqual(['x:1', 'x:1', 'y:2']);

    await off1();
    got.length = 0;
    await pubsub.publish(x, '3');
    await pubsub.publish(y, '4');
    await until(() => got.length === 1);
    await Bun.sleep(30);
    expect(got).toEqual(['x:3']);
    await off2();
  });

  test('works when the shared client is not connected yet (verifyConnection: false)', async () => {
    const { pubsub } = await setup({ verifyConnection: false });
    const ch = unique();
    const got: string[] = [];

    await pubsub.subscribe(ch, (m) => void got.push(m));
    await pubsub.publish(ch, 'x');
    await until(() => got.length === 1);
    await Bun.sleep(30);
    expect(got).toEqual(['x']);
  });

  test('a subscribe that fails part-way leaves no channel subscribed without handlers', async () => {
    const adm = await admin();
    const user = `bunavel-test-${crypto.randomUUID()}`;
    const prefix = unique();

    // A user that may only use channels under `prefix:ok:`.
    await adm.send('ACL', ['SETUSER', user, 'on', '>pw', '~*', `&${prefix}:ok:*`, '+@all']);

    try {
      const url = new URL(REDIS_URL!);

      url.username = user;
      url.password = 'pw';
      const { pubsub } = await setup({ url: url.toString() });
      const allowed = `${prefix}:ok:a`;

      // Bun closes the connection on a server error in subscriber mode; the subscribe rejects.
      await expect(pubsub.subscribe([allowed, `${prefix}:denied`], () => {})).rejects.toThrow();
      expect(pubsub.channels).toEqual([]);
      await until(async () => (await numsub(adm, allowed)) === 0);
      // It reconnects without retrying the denied channel, and allowed channels still work.
      await until(() => pubsub.connected);
      const got: string[] = [];

      await pubsub.subscribe(allowed, (m) => void got.push(m));
      await adm.publish(allowed, 'x');
      await until(() => got.length === 1);
    } finally {
      await adm.send('ACL', ['DELUSER', user]);
    }
  });

  test('the shared client still runs normal commands while subscribed', async () => {
    const { pubsub, redis } = await setup();
    const ch = unique();

    await pubsub.subscribe(ch, () => {});
    const key = unique();

    await redis.set(key, 'v');
    expect(await redis.get(key)).toBe('v');
    expect(await redis.del(key)).toBe(1);
    expect(await redis.ping()).toBe('PONG');
  });

  test('a throwing or rejecting handler is logged and does not affect others or the connection', async () => {
    const { pubsub, logs } = await setup();
    const ch = unique();
    const got: string[] = [];

    await pubsub.subscribe(ch, () => {
      throw new Error('sync boom');
    });
    await pubsub.subscribe(ch, async () => {
      throw new Error('async boom');
    });
    await pubsub.subscribe(ch, (m) => void got.push(m));
    await pubsub.publish(ch, 'a');
    await pubsub.publish(ch, 'b');
    await until(() => got.length === 2 && logs.errors.length === 4);
    expect(got).toEqual(['a', 'b']);
    expect(logs.errors.map((e) => (e.error as Error).message).sort()).toEqual([
      'async boom',
      'async boom',
      'sync boom',
      'sync boom',
    ]);
    expect(logs.errors[0]!.message).toContain(ch);
    expect(pubsub.connected).toBe(true);
  });

  test('JSON helpers round-trip values and skip invalid JSON', async () => {
    const { pubsub, logs } = await setup();
    const ch = unique();
    const got: Array<{ id: number }> = [];

    await pubsub.subscribeJson<{ id: number }>(ch, (v) => void got.push(v));
    await pubsub.publish(ch, 'not json');
    await pubsub.publishJson(ch, { id: 7 });
    await until(() => got.length === 1);
    expect(got).toEqual([{ id: 7 }]);
    expect(logs.errors.some((e) => e.message.includes('invalid JSON'))).toBe(true);
  });

  test('subscriptions are back after the connection drops (Bun subscribes again), once', async () => {
    const px = redisProxy(REDIS_URL!);

    try {
      const { pubsub } = await setup({ url: px.url });
      const adm = await admin();
      const ch = unique();
      const got: string[] = [];

      await pubsub.subscribe(ch, (m) => void got.push(m));
      await px.kill(adm);
      expect(await numsub(adm, ch)).toBe(0);
      await until(async () => (await numsub(adm, ch)) === 1);
      await pubsub.publish(ch, 'after');
      await until(() => got.length === 1);
      await Bun.sleep(30);
      // Exactly once: no duplicate listener behind.
      expect(got).toEqual(['after']);
    } finally {
      px.stop();
    }
  });

  test("ready() waits for Bun's restore after a drop, then a publish is received", async () => {
    const px = redisProxy(REDIS_URL!);

    try {
      const { pubsub } = await setup({ url: px.url });
      const adm = await admin();
      const ch = unique();
      const got: string[] = [];

      await pubsub.subscribe(ch, (m) => void got.push(m));
      await pubsub.ready();
      await px.kill(adm);
      await until(() => !pubsub.connected);
      // Without waiting for anything else: ready() alone covers the reconnect.
      await pubsub.ready();
      expect(await numsub(adm, ch)).toBe(1);
      expect(await pubsub.publish(ch, 'after')).toBe(1);
      await until(() => got.length === 1);
      await pubsub.close();
      expect(await pubsub.ready().catch((e: Error) => e.message)).toBe('RedisPubSub: closed');
    } finally {
      px.stop();
    }
  });

  test('ready() called during the first connect resolves once it is connected', async () => {
    const client = new RedisClient(REDIS_URL!);

    raw.push(client);
    await client.connect();
    const pubsub = new RedisPubSub('t', client as Redis, () => new RedisClient(REDIS_URL!));

    try {
      const subscribed = pubsub.subscribe(unique(), () => {});
      // Once the subscriber exists, while it is still connecting.
      const opened = () => (pubsub as unknown as { current?: unknown }).current !== undefined;

      for (let i = 0; i < 1000 && !opened(); i++) await Promise.resolve();

      expect(opened()).toBe(true);
      expect(pubsub.connected).toBe(false);
      const ready = pubsub.ready();
      const outcome = await Promise.race([
        ready.then(() => 'resolved'),
        Bun.sleep(2000).then(() => 'hung'),
      ]);

      expect(outcome).toBe('resolved');
      expect(pubsub.connected).toBe(true);
      await subscribed;
    } finally {
      await pubsub.close();
    }
  });

  test("ready() waits while Bun's restore is still in flight", async () => {
    const px = redisProxy(REDIS_URL!);

    try {
      const { pubsub } = await setup({ url: px.url });
      const adm = await admin();
      const ch = unique();

      await pubsub.subscribe(ch, () => {});
      // The reconnect passes its handshake, then the SUBSCRIBE goes unanswered.
      px.mode = 'stall';
      await px.kill(adm);
      // Bun's SUBSCRIBE reached Redis; its reply is held back.
      await until(async () => pubsub.connected && (await numsub(adm, ch)) === 1, 5000);
      let settled = false;

      void pubsub.ready().then(
        () => (settled = true),
        () => (settled = true),
      );
      await Bun.sleep(200);
      expect(settled).toBe(false);
      // A healthy reconnect ends the wait.
      px.mode = 'pass';
      px.killAll();
      await until(() => settled, 5000);
    } finally {
      px.stop();
    }
  });

  test('close() ends a ready() waiting for a reconnect', async () => {
    const px = redisProxy(REDIS_URL!);

    try {
      const { pubsub } = await setup({ url: px.url });
      const adm = await admin();

      await pubsub.subscribe(unique(), () => {});
      px.mode = 'refuse';
      await px.kill(adm);
      await until(() => !pubsub.connected);
      const ready = pubsub.ready().catch((e: Error) => e.message);

      await Bun.sleep(50);
      await pubsub.close();
      expect(await ready).toBe('RedisPubSub: closed');
    } finally {
      px.stop();
    }
  });

  test('idleTimeout on the base connection does not drop a quiet subscriber', async () => {
    const { pubsub, logs } = await setup({ idleTimeout: 100 });
    const adm = await admin();
    const ch = unique();
    const got: string[] = [];

    await pubsub.subscribe(ch, (m) => void got.push(m));

    // Gaps longer than idleTimeout: a subscriber that inherited it would drop between messages.
    for (let i = 0; i < 4; i++) {
      await Bun.sleep(250);
      await adm.publish(ch, String(i));
    }

    await until(() => got.length === 4);
    expect(got).toEqual(['0', '1', '2', '3']);
    expect(pubsub.connected).toBe(true);
    expect(logs.warnings).toEqual([]);
  });

  test('when Bun gives up, retries at once and warns once', async () => {
    // Built directly: duplicate() copies idleTimeout, so Bun closes the subscriber when quiet.
    const client = new RedisClient(REDIS_URL!, { idleTimeout: 100 });

    await client.connect();
    raw.push(client);
    const pubsub = new RedisPubSub('t', client as Redis);
    const logs = captureLogger();

    pubsub.logger = logs.logger;
    const adm = await admin();
    const ch = unique();
    const got: string[] = [];

    try {
      await pubsub.subscribe(ch, (m) => void got.push(m));

      for (let i = 0; i < 4; i++) {
        await Bun.sleep(250);
        await adm.publish(ch, String(i));
      }

      await until(() => got.length === 4);
      expect(got).toEqual(['0', '1', '2', '3']);
      expect(logs.warnings.length).toBe(1); // throttled
      expect(logs.warnings[0]).toContain('reconnecting');
    } finally {
      await pubsub.close();
    }
  });

  test('unsubscribing during an outage, then subscribing again, delivers once', async () => {
    const px = redisProxy(REDIS_URL!);

    try {
      const { pubsub } = await setup({ url: px.url });
      const adm = await admin();
      const ch = unique();
      const off = await pubsub.subscribe(ch, () => {});

      px.mode = 'refuse';
      px.killAll();
      await until(() => !pubsub.connected);
      await off(); // the only channel: nothing is left to restore on reconnect
      px.mode = 'pass';
      await until(() => pubsub.connected, 5000);
      await Bun.sleep(50); // let Bun's restore run
      const got: string[] = [];

      await pubsub.subscribe(ch, (m) => void got.push(m));
      await adm.publish(ch, '1');
      await until(() => got.length >= 1);
      await Bun.sleep(30);
      // Bun's stale listener from before the outage must not fire too.
      expect(got).toEqual(['1']);
    } finally {
      px.stop();
    }
  });

  test('onReconnect: told on each reconnect; one that throws stops neither the others nor the restore', async () => {
    const px = redisProxy(REDIS_URL!);
    const client = new RedisClient(px.url);
    const pubsub = new RedisPubSub('t', client as Redis);
    const logs = captureLogger();

    pubsub.logger = logs.logger;

    try {
      const received: string[] = [];

      await pubsub.subscribe('rc', (m) => void received.push(m));
      let told = 0;
      const off = pubsub.onReconnect(() => {
        throw new Error('listener failed');
      });

      pubsub.onReconnect(() => void told++);
      px.killAll();
      await until(() => told === 1, 5000);
      await pubsub.ready();
      // Subscribed again: messages arrive again.
      const publisher = new RedisClient(REDIS_URL);

      try {
        await until(async () => (await publisher.publish('rc', 'back')) > 0);
      } finally {
        publisher.close();
      }

      await until(() => received.includes('back'));
      expect(logs.errors.map((e) => e.message)).toContain('an onReconnect listener threw');
      off();
    } finally {
      await pubsub.close();
      client.close();
      px.stop();
    }
  });

  test("Bun's restore cut off by another drop is redone on the next reconnect", async () => {
    const px = redisProxy(REDIS_URL!);

    try {
      const { pubsub } = await setup({ url: px.url });
      const adm = await admin();
      const ch = unique();
      const got: string[] = [];

      await pubsub.subscribe(ch, (m) => void got.push(m));
      px.mode = 'stall'; // the reconnect completes its handshake, then Bun's SUBSCRIBE gets no reply
      await px.kill(adm);
      expect(await numsub(adm, ch)).toBe(0);
      // Bun's SUBSCRIBE reached Redis; its reply is held back, so it hangs.
      await until(async () => (await numsub(adm, ch)) === 1, 5000);
      px.mode = 'pass';
      await px.kill(adm); // cuts off the hanging restore
      expect(await numsub(adm, ch)).toBe(0);
      // Only a new connection can subscribe now: the killed one is gone from the server.
      await until(async () => pubsub.connected && (await numsub(adm, ch)) === 1, 8000);
      await adm.publish(ch, '1');
      await until(() => got.length >= 1);
      await Bun.sleep(30);
      expect(got).toEqual(['1']);
    } finally {
      px.stop();
    }
  });

  test("Bun's restore cut off one reply later recovers, without duplicates", async () => {
    const px = redisProxy(REDIS_URL!);

    try {
      const { pubsub } = await setup({ url: px.url });
      const adm = await admin();
      const ch = unique();
      const got: string[] = [];

      await pubsub.subscribe(ch, (m) => void got.push(m));
      // Two replies pass, then the connection stalls.
      px.stallAfter = 2;
      px.mode = 'stall';
      await px.kill(adm);
      expect(await numsub(adm, ch)).toBe(0);
      await until(async () => (await numsub(adm, ch)) === 1, 5000);
      px.mode = 'pass';
      await px.kill(adm);
      expect(await numsub(adm, ch)).toBe(0);
      await until(async () => pubsub.connected && (await numsub(adm, ch)) === 1, 8000);
      await adm.publish(ch, '1');
      await until(() => got.length >= 1);
      await Bun.sleep(30);
      expect(got).toEqual(['1']);
    } finally {
      px.stop();
    }
  });

  test('unsubscribing and subscribing again while disconnected: one delivery, to the new handler', async () => {
    const px = redisProxy(REDIS_URL!);

    try {
      const { pubsub } = await setup({ url: px.url });
      const adm = await admin();
      const ch = unique();
      const before: string[] = [];
      const after: string[] = [];
      const off = await pubsub.subscribe(ch, (m) => void before.push(m));

      px.mode = 'refuse';
      px.killAll();
      await until(() => !pubsub.connected);
      await off();
      const again = pubsub.subscribe(ch, (m) => void after.push(m));

      px.mode = 'pass';
      await again;
      await until(() => pubsub.connected, 5000);
      await pubsub.ready();
      await until(async () => (await numsub(adm, ch)) === 1, 5000);
      await adm.publish(ch, '1');
      await until(() => after.length >= 1);
      await Bun.sleep(30);
      expect({ before, after }).toEqual({ before: [], after: ['1'] });
    } finally {
      px.stop();
    }
  });

  test('a channel the server refuses when Bun restores it is dropped and logged; subscribe() retries it', async () => {
    const adm = await admin();
    const user = `bunavel-test-${crypto.randomUUID()}`;
    const [ok, gone] = [unique(), unique()];

    await adm.send('ACL', [
      'SETUSER',
      user,
      'on',
      '>pw',
      '+@all',
      '~*',
      'resetchannels',
      `&${ok}`,
      `&${gone}`,
    ]);

    try {
      const url = new URL(REDIS_URL!);

      url.username = user;
      url.password = 'pw';
      const { pubsub, logs } = await setup({ url: url.href });
      const got: string[] = [];

      await pubsub.subscribe(ok, (m, c) => void got.push(`${c === ok ? 'ok' : 'gone'}:${m}`));
      await pubsub.subscribe(gone, (m, c) => void got.push(`${c === ok ? 'ok' : 'gone'}:${m}`));
      // `gone` is forbidden now; every connection of the user drops and Bun reconnects.
      await adm.send('ACL', ['SETUSER', user, 'resetchannels', `&${ok}`]);
      await adm.send('CLIENT', ['KILL', 'USER', user]);
      await until(() => logs.errors.length > 0, 5000);
      await pubsub.ready();
      expect(logs.errors[0]!.message).toContain(
        `channel "${gone}" was refused when the subscriber reconnected`,
      );
      expect(pubsub.connected).toBe(true);
      await adm.publish(ok, '1');
      await until(() => got.length === 1);
      expect(got).toEqual(['ok:1']);
      // Allowed again: subscribing sends the channel again.
      await adm.send('ACL', ['SETUSER', user, `&${gone}`]);
      await pubsub.subscribe(gone, () => {});
      await adm.publish(gone, '2');
      await until(() => got.includes('gone:2'));
      expect(await numsub(adm, gone)).toBe(1);
    } finally {
      await adm.send('ACL', ['DELUSER', user]);
    }
  });

  test("another client's refusal of the same channel, during this restore, drops nothing here", async () => {
    const adm = await admin();
    const id = crypto.randomUUID();
    const [limited, full] = [`bunavel-test-lim-${id}`, `bunavel-test-full-${id}`];
    const [own, shared] = [unique(), unique()];
    const px = redisProxy(REDIS_URL!);

    const as = (user: string, base: string) => {
      const url = new URL(base);

      url.username = user;
      url.password = 'pw';

      return url.href;
    };

    for (const user of [limited, full])
      await adm.send('ACL', ['SETUSER', user, 'on', '>pw', '+@all', '~*', 'allchannels']);

    try {
      // A: may lose `shared`; B, behind a slow proxy, keeps every channel.
      const a = await setup({ url: as(limited, REDIS_URL!) });
      const b = await setup({ url: as(full, px.url) });
      const got: string[] = [];

      await a.pubsub.subscribe(own, () => {});
      await a.pubsub.subscribe(shared, () => {});
      await b.pubsub.subscribe(shared, (m) => void got.push(m));
      // B reconnects first, and its restore's replies come 500 ms late...
      px.delay = 500;
      let bBack = false;

      b.pubsub.onReconnect(() => (bBack = true));
      px.killAll();
      await until(() => bBack, 5000);
      // ...so A's refusal of `shared` lands inside it (Bun warns, naming only the channel).
      // Redis drops A's subscriber itself when the ACL takes a channel it has away.
      await adm.send('ACL', ['SETUSER', limited, 'resetchannels', `&${own}`]);
      await until(() => a.logs.errors.length > 0, 5000);
      await b.pubsub.ready();
      expect(a.logs.errors[0]!.message).toContain(`channel "${shared}" was refused`);
      expect(b.logs.errors).toEqual([]);
      px.delay = 0;
      await adm.publish(shared, 'still');
      await until(() => got.length === 1, 5000);
      expect(got).toEqual(['still']);
    } finally {
      px.stop();

      for (const user of [limited, full]) await adm.send('ACL', ['DELUSER', user]);
    }
  });

  test('a reconnect after unsubscribing everything logs nothing', async () => {
    const px = redisProxy(REDIS_URL!);

    try {
      const { pubsub, logs } = await setup({ url: px.url });
      const off = await pubsub.subscribe(unique(), () => {});

      await off(); // the client leaves subscriber mode
      px.killAll();
      await until(() => pubsub.connected, 5000);
      await Bun.sleep(100);
      expect(logs.errors).toEqual([]);
    } finally {
      px.stop();
    }
  });

  test('an unsubscribe while disconnected is not restored on reconnect', async () => {
    const px = redisProxy(REDIS_URL!);

    try {
      const { pubsub } = await setup({ url: px.url });
      const adm = await admin();
      const [a, b] = [unique(), unique()];
      const offA = await pubsub.subscribe(a, () => {});
      const got: string[] = [];

      await pubsub.subscribe(b, (m) => void got.push(m));
      px.mode = 'refuse';
      px.killAll();
      await until(() => !pubsub.connected);
      await offA(); // resolves without the server
      px.mode = 'pass';
      await until(async () => pubsub.connected && (await numsub(adm, b)) === 1, 5000);
      expect(await numsub(adm, a)).toBe(0);
      await adm.publish(b, 'x');
      await until(() => got.length === 1);
      expect(pubsub.channels).toEqual([b]);
    } finally {
      px.stop();
    }
  });

  test('close() does not wait for a first subscribe stuck connecting', async () => {
    const px = redisProxy(REDIS_URL!);

    try {
      const { pubsub } = await setup({ url: px.url, connectionTimeout: 1500 });

      px.mode = 'hole';
      const pending = pubsub.subscribe(unique(), () => {});

      pending.catch(() => {});
      await Bun.sleep(50);
      const t = performance.now();

      await pubsub.close();
      expect(performance.now() - t).toBeLessThan(200);
      await expect(pending).rejects.toThrow(/closed/);
    } finally {
      px.stop();
    }
  });

  test('a subscribe() queued when close() lands rejects', async () => {
    const { pubsub } = await setup();
    const first = pubsub.subscribe(unique(), () => {});
    const queued = pubsub.subscribe(unique(), () => {});

    first.catch(() => {});
    await pubsub.close();
    await expect(queued).rejects.toThrow(/closed/);
  });

  test('a handler returning a rejecting thenable is logged', async () => {
    const { pubsub, logs } = await setup();
    const ch = unique();

    await pubsub.subscribe(ch, () => ({
      // oxlint-disable-next-line unicorn/no-thenable -- deliberately a thenable, not a Promise
      then: (_ok: unknown, fail: (e: unknown) => void) => fail(new Error('thenable boom')),
    }));
    await pubsub.publish(ch, 'x');
    await until(() => logs.errors.length === 1);
    expect((logs.errors[0]!.error as Error).message).toBe('thenable boom');
  });

  test('shutdown closes the subscriber connection', async () => {
    const { app, pubsub } = await setup();
    const adm = await admin();
    const ch = unique();

    await pubsub.subscribe(ch, () => {});
    expect(await numsub(adm, ch)).toBe(1);
    await app.close();
    apps.length = 0;
    expect(pubsub.connected).toBe(false);
    await until(async () => (await numsub(adm, ch)) === 0);
    await expect(pubsub.subscribe(ch, () => {})).rejects.toThrow(/closed/);
  });

  test('named connections get their own RedisPubSub', async () => {
    class Svc {
      main = inject(RedisPubSub);
      other = inject(RedisModule.pubsub('other'));
    }
    @Module({
      imports: [
        RedisModule.forRoot(REDIS_URL!),
        RedisModule.forRoot({ name: 'other', url: REDIS_URL! }),
      ],
      providers: [Svc],
    })
    class M {}
    const app = await Bunavel.create(M);

    apps.push(app);
    const svc = app.get(Svc);

    expect(svc.other).not.toBe(svc.main);
    expect(svc.other.name).toBe('other');
    const ch = unique();
    const got: string[] = [];

    await svc.other.subscribe(ch, (m) => void got.push(m));
    await svc.main.publish(ch, 'cross');
    await until(() => got.length === 1);
    expect(svc.main.connected).toBe(false);
  });

  test('@OnRedisMessage discovery skips a useValue provider without a constructor', async () => {
    const ch = unique();

    class Listener {
      seen: string[] = [];
      @OnRedisMessage(ch)
      on(message: string) {
        this.seen.push(message);
      }
    }
    @Module({
      imports: [RedisModule.forRoot(REDIS_URL!)],
      providers: [
        Listener,
        { provide: new InjectionToken<object>('V'), useValue: Object.create(null) },
      ],
    })
    class M {}
    const app = await Bunavel.create(M);

    apps.push(app);
    await app.init();
    await app.get(RedisPubSub).publish(ch, 'hi');
    await until(() => app.get(Listener).seen.length === 1);
  });

  test('@OnRedisMessage subscribes methods at bootstrap and stops on shutdown', async () => {
    const ch = unique();
    const jsonCh = unique();
    const otherCh = unique();

    class Listener {
      seen: string[] = [];
      orders: Array<{ id: number }> = [];
      other: string[] = [];
      @OnRedisMessage(ch)
      onMessage(message: string, channel: string) {
        this.seen.push(`${channel === ch ? 'ch' : '?'}:${message}`);
      }
      @OnRedisMessage(jsonCh, { json: true })
      onOrder(order: { id: number }) {
        this.orders.push(order);
      }
      @OnRedisMessage(otherCh, { connection: 'other' })
      onOther(message: string) {
        this.other.push(message);
      }
    }
    @Module({
      imports: [
        RedisModule.forRoot(REDIS_URL!),
        RedisModule.forRoot({ name: 'other', url: REDIS_URL! }),
      ],
      providers: [Listener],
    })
    class M {}
    const app = await Bunavel.create(M);

    apps.push(app);
    await app.init();
    const adm = await admin();
    const listener = app.get(Listener);
    const pubsub = app.get(RedisPubSub);

    expect(await numsub(adm, ch)).toBe(1); // subscribed once, not once per RedisModule
    await pubsub.publish(ch, 'hi');
    await pubsub.publishJson(jsonCh, { id: 1 });
    await pubsub.publish(otherCh, 'o');
    await until(
      () =>
        listener.seen.length === 1 && listener.orders.length === 1 && listener.other.length === 1,
    );
    expect(listener.seen).toEqual(['ch:hi']);
    expect(listener.orders).toEqual([{ id: 1 }]);
    expect(app.get(RedisModule.pubsub('other')).channels).toEqual([otherCh]);

    await app.close();
    apps.length = 0;
    await until(async () => (await numsub(adm, ch)) === 0);
  });

  test('@OnRedisMessage: a failed bootstrap subscribes nothing, and a retried init() works', async () => {
    const px = redisProxy(REDIS_URL!);

    try {
      const ok = unique();
      const flaky = unique();

      class Listener {
        @OnRedisMessage(ok)
        onOk() {}
        @OnRedisMessage(flaky, { connection: 'flaky' })
        onFlaky() {}
      }
      @Module({
        imports: [
          RedisModule.forRoot(REDIS_URL!),
          RedisModule.forRoot({
            name: 'flaky',
            url: px.url,
            maxRetries: 0,
            connectionTimeout: 300,
          }),
        ],
        providers: [Listener],
      })
      class M {}
      const app = await Bunavel.create(M);

      apps.push(app);
      const adm = await admin();

      px.mode = 'refuse'; // the base connected; the subscriber's connect fails
      await expect(app.init()).rejects.toThrow();
      expect(await numsub(adm, ok)).toBe(0); // the one that worked was undone
      px.mode = 'pass';
      await app.init();
      expect(await numsub(adm, ok)).toBe(1);
      expect(await numsub(adm, flaky)).toBe(1);
    } finally {
      px.stop();
    }
  });

  test('@OnRedisMessage on a transient provider fails boot', async () => {
    @Injectable({ scope: Scope.TRANSIENT })
    class Listener {
      @OnRedisMessage('x')
      on() {}
    }
    @Module({ imports: [RedisModule.forRoot(REDIS_URL!)], providers: [Listener] })
    class M {}
    const app = await Bunavel.create(M);

    apps.push(app);
    await expect(app.init()).rejects.toThrow(
      /Listener\.on, but Listener is .*Message listeners need a singleton/,
    );
  });

  test('@OnRedisMessage validates every connection before subscribing any', async () => {
    const ok = unique();

    class Listener {
      @OnRedisMessage(ok)
      onOk() {}
    }
    class NoDefault {
      @OnRedisMessage('x')
      on() {}
    }
    @Module({
      imports: [RedisModule.forRoot(REDIS_URL!)],
      providers: [Listener, MissingListener],
    })
    class M {}
    const app = await Bunavel.create(M);

    apps.push(app);
    await expect(app.init()).rejects.toThrow(/no Redis connection named "missing"/);
    expect(await numsub(await admin(), ok)).toBe(0);

    @Module({
      imports: [RedisModule.forRoot({ name: 'only', url: REDIS_URL! })],
      providers: [NoDefault],
    })
    class N {}
    const app2 = await Bunavel.create(N);

    apps.push(app2);
    await expect(app2.init()).rejects.toThrow(/no default Redis connection/);
  });
});
