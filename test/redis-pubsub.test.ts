import { afterEach, describe, expect, test } from 'bun:test';
import { RedisClient } from 'bun';
import { connect, createServer, type Socket } from 'node:net';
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

/**
 * TCP proxy in front of Redis. `refuse` drops new connections; `hole` accepts and forwards nothing;
 * `stall` makes new connections pass only their first `stallAfter` replies (default 1: the
 * handshake), then go quiet.
 */
function proxy(target: string) {
  const { hostname, port } = new URL(target);
  const sockets = new Set<Socket>();
  type Mode = 'pass' | 'refuse' | 'hole' | 'stall';
  const state = { mode: 'pass' as Mode, stallAfter: 1 };
  const server = createServer((client) => {
    if (state.mode === 'refuse') return void client.destroy();
    const upstream = connect(Number(port) || 6379, hostname);
    sockets.add(client).add(upstream);
    const stall = state.mode === 'stall';
    const allowed = state.stallAfter;
    let replies = 0;
    client.on('data', (d) => void (state.mode !== 'hole' && upstream.write(d)));
    upstream.on('data', (d) => {
      if (state.mode === 'hole' || (stall && replies++ >= allowed)) return;
      client.write(d);
    });
    const end = () => {
      client.destroy();
      upstream.destroy();
      sockets.delete(client);
      sockets.delete(upstream);
    };
    for (const s of [client, upstream]) s.on('close', end).on('error', end);
  });
  server.listen(0, '127.0.0.1');
  const address = server.address();
  const listening = typeof address === 'object' && address ? address.port : 0;
  const killAll = () => {
    for (const s of sockets) s.destroy();
  };
  return {
    url: `redis://127.0.0.1:${listening}`,
    get mode() {
      return state.mode;
    },
    set mode(m: Mode) {
      state.mode = m;
    },
    set stallAfter(n: number) {
      state.stallAfter = n;
    },
    killAll,
    stop: () => {
      killAll();
      server.close();
    },
  };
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
    // Bun 1.4.5 mishandles multi-channel UNSUBSCRIBE/SUBSCRIBE replies; we send one channel per command.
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

  test('re-subscribes after the connection drops (Bun does not)', async () => {
    const { pubsub } = await setup();
    const adm = await admin();
    const ch = unique();
    const got: string[] = [];
    await pubsub.subscribe(ch, (m) => void got.push(m));
    // Only this pubsub's subscriber: other suites share this Redis. Test-only access to it.
    const subscriber = (pubsub as unknown as { current: RedisClient }).current;
    const id = await subscriber.send('CLIENT', ['ID']);
    await adm.send('CLIENT', ['KILL', 'ID', String(id)]);
    await until(async () => (await numsub(adm, ch)) === 1);
    await pubsub.publish(ch, 'after');
    await until(() => got.length === 1);
    await Bun.sleep(30);
    // Exactly once: the re-subscribe must not leave a duplicate listener behind.
    expect(got).toEqual(['after']);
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
    const px = proxy(REDIS_URL!);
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
      await Bun.sleep(50); // let the reconnect's re-subscribe run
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

  test('a re-subscribe cut off by another drop is retried on the next reconnect', async () => {
    const px = proxy(REDIS_URL!);
    try {
      const { pubsub } = await setup({ url: px.url });
      const adm = await admin();
      const ch = unique();
      const got: string[] = [];
      await pubsub.subscribe(ch, (m) => void got.push(m));
      px.mode = 'stall'; // the reconnect completes its handshake, then the re-subscribe gets no reply
      px.killAll();
      await until(() => pubsub.connected, 5000);
      await Bun.sleep(100);
      px.mode = 'pass';
      px.killAll(); // fails the hanging re-subscribe
      await until(async () => pubsub.connected && (await numsub(adm, ch)) === 1, 8000);
      await adm.publish(ch, '1');
      await until(() => got.length >= 1);
      await Bun.sleep(30);
      expect(got).toEqual(['1']);
    } finally {
      px.stop();
    }
  });

  test('a re-subscribe cut off between UNSUBSCRIBE and SUBSCRIBE recovers, without duplicates', async () => {
    const px = proxy(REDIS_URL!);
    try {
      const { pubsub } = await setup({ url: px.url });
      const adm = await admin();
      const ch = unique();
      const got: string[] = [];
      await pubsub.subscribe(ch, (m) => void got.push(m));
      // Handshake and the re-subscribe's UNSUBSCRIBE get replies; its SUBSCRIBE hangs.
      px.stallAfter = 2;
      px.mode = 'stall';
      px.killAll();
      await until(() => pubsub.connected, 5000);
      await Bun.sleep(150);
      px.mode = 'pass';
      px.killAll();
      await until(async () => pubsub.connected && (await numsub(adm, ch)) === 1, 8000);
      await adm.publish(ch, '1');
      await until(() => got.length >= 1);
      await Bun.sleep(30);
      expect(got).toEqual(['1']);
    } finally {
      px.stop();
    }
  });

  test('a reconnect after unsubscribing everything logs nothing', async () => {
    const px = proxy(REDIS_URL!);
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
    const px = proxy(REDIS_URL!);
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
    const px = proxy(REDIS_URL!);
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
    const px = proxy(REDIS_URL!);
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
