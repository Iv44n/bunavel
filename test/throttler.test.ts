import { describe, expect, spyOn, test } from 'bun:test';
import { RedisClient } from 'bun';
import {
  Bunavel,
  Catch,
  Controller,
  Get,
  HttpException,
  Module,
  Test,
  UseGuards,
  type Application,
  type Context,
  type DynamicModule,
} from 'bunavel';
import { Redis, RedisModule } from 'bunavel/redis';
import {
  MemoryThrottlerStorage,
  RedisThrottlerStorage,
  SkipThrottle,
  Throttle,
  ThrottlerException,
  ThrottlerGuard,
  ThrottlerModule,
  ThrottlerStorage,
  clientIp,
  minutes,
  normalizeIp,
  seconds,
  type ThrottlerModuleOptions,
  type ThrottlerRecord,
} from 'bunavel/throttler';
import { listenLocal } from './fixtures/listen';

/** A clock the test moves by hand. */
function clock(start = 1_000_000) {
  let now = start;

  return {
    now: () => now,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

@Controller('/a')
class AController {
  @Get('/')
  index() {
    return { ok: true };
  }

  @Get('/raw')
  raw() {
    return new Response('raw', { headers: { 'x-own': '1' } });
  }

  @Get('/strict')
  @Throttle({ default: { limit: 1 } })
  strict() {
    return 'strict';
  }

  @Get('/free')
  @SkipThrottle()
  free() {
    return 'free';
  }
}

async function makeApp(
  options: Omit<ThrottlerModuleOptions, 'storage'> & {
    storage?: ThrottlerModuleOptions['storage'];
  },
  controllers: Function[] = [AController],
  guard: Function = ThrottlerGuard,
): Promise<Application> {
  @Module({
    imports: [ThrottlerModule.forRoot(options)],
    controllers: controllers as never[],
  })
  class M {}
  const app = await Bunavel.create(M);

  app.useGlobalGuards(guard as typeof ThrottlerGuard);

  return app;
}

const from = (ip: string, extra: Record<string, string> = {}) => ({
  headers: { 'x-forwarded-for': ip, ...extra },
});

describe('ThrottlerGuard (memory store)', () => {
  test('allows `limit` requests per window, then answers 429 with Retry-After', async () => {
    const c = clock();
    const app = await makeApp({
      throttlers: [{ limit: 2, ttl: seconds(10) }],
      storage: new MemoryThrottlerStorage({ now: c.now }),
      trustProxy: 1,
    });
    const first = await app.handle('/a', from('1.1.1.1'));

    expect(first.status).toBe(200);
    expect(first.headers.get('ratelimit-limit')).toBe('2');
    expect(first.headers.get('ratelimit-remaining')).toBe('1');
    expect(first.headers.get('ratelimit-reset')).toBe('10');
    expect(first.headers.get('ratelimit-policy')).toBe('2;w=10');

    c.advance(4_000);
    const second = await app.handle('/a', from('1.1.1.1'));

    expect(second.status).toBe(200);
    expect(second.headers.get('ratelimit-remaining')).toBe('0');
    expect(second.headers.get('ratelimit-reset')).toBe('6');

    const third = await app.handle('/a', from('1.1.1.1'));

    expect(third.status).toBe(429);
    expect(await third.json()).toEqual({ statusCode: 429, message: 'Too Many Requests' });
    expect(third.headers.get('retry-after')).toBe('6');
    expect(third.headers.get('ratelimit-remaining')).toBe('0');
    expect(third.headers.get('ratelimit-limit')).toBe('2');

    // The window started at the first request: 10 s later it's a fresh one.
    c.advance(6_000);
    const fresh = await app.handle('/a', from('1.1.1.1'));

    expect(fresh.status).toBe(200);
    expect(fresh.headers.get('ratelimit-remaining')).toBe('1');
  });

  test('clients and routes are counted separately', async () => {
    const app = await makeApp({
      throttlers: [{ limit: 1, ttl: minutes(1) }],
      storage: new MemoryThrottlerStorage({ now: clock().now }),
      trustProxy: 1,
    });

    expect((await app.handle('/a', from('1.1.1.1'))).status).toBe(200);
    expect((await app.handle('/a', from('1.1.1.1'))).status).toBe(429);
    expect((await app.handle('/a', from('2.2.2.2'))).status).toBe(200);
    expect((await app.handle('/a/raw', from('1.1.1.1'))).status).toBe(200);
  });

  test('headers reach a Response the handler built itself, without overriding its own', async () => {
    const app = await makeApp({
      throttlers: [{ limit: 5, ttl: minutes(1) }],
      storage: new MemoryThrottlerStorage(),
    });
    const res = await app.handle('/a/raw');

    expect(await res.text()).toBe('raw');
    expect(res.headers.get('x-own')).toBe('1');
    expect(res.headers.get('ratelimit-remaining')).toBe('4');
  });

  test('headers: false leaves allowed responses alone; 429s still carry them', async () => {
    const app = await makeApp({
      throttlers: [{ limit: 1, ttl: minutes(1) }],
      storage: new MemoryThrottlerStorage(),
      headers: false,
      errorMessage: 'Slow down',
    });
    const ok = await app.handle('/a');

    expect(ok.headers.get('ratelimit-limit')).toBeNull();
    const limited = await app.handle('/a');

    expect(limited.status).toBe(429);
    expect(((await limited.json()) as { message: string }).message).toBe('Slow down');
    expect(limited.headers.get('retry-after')).toBe('60');
    expect(limited.headers.get('ratelimit-limit')).toBe('1');
  });

  test('@Throttle overrides the limit for one route; @SkipThrottle() skips it', async () => {
    const app = await makeApp({
      throttlers: [{ limit: 3, ttl: minutes(1) }],
      storage: new MemoryThrottlerStorage(),
    });

    expect((await app.handle('/a/strict')).status).toBe(200);
    const limited = await app.handle('/a/strict');

    expect(limited.status).toBe(429);
    expect(limited.headers.get('ratelimit-limit')).toBe('1');

    for (let i = 0; i < 10; i++) {
      const res = await app.handle('/a/free');

      expect(res.status).toBe(200);
      expect(res.headers.get('ratelimit-limit')).toBeNull();
    }
  });

  test('several named limits all apply; headers describe the one closest to running out', async () => {
    const c = clock();
    const app = await makeApp({
      throttlers: [
        { name: 'short', limit: 2, ttl: seconds(1) },
        { name: 'long', limit: 3, ttl: minutes(1) },
      ],
      storage: new MemoryThrottlerStorage({ now: c.now }),
    });
    const r1 = await app.handle('/a');

    expect(r1.headers.get('ratelimit-policy')).toBe('2;w=1, 3;w=60');
    // short: 1 left (1 s); long: 2 left (60 s) → short is closer to running out.
    expect(r1.headers.get('ratelimit-limit')).toBe('2');
    expect(r1.headers.get('ratelimit-remaining')).toBe('1');
    c.advance(1_000);
    const r2 = await app.handle('/a');

    // short: new window, 1 left; long: 1 left but resets later → long.
    expect(r2.headers.get('ratelimit-limit')).toBe('3');
    expect(r2.headers.get('ratelimit-remaining')).toBe('1');
    c.advance(1_000);
    expect((await app.handle('/a')).status).toBe(200);
    c.advance(1_000);
    const blocked = await app.handle('/a');

    expect(blocked.status).toBe(429);
    expect(blocked.headers.get('retry-after')).toBe('57');
  });

  test('named overrides and skips merge between controller and method', async () => {
    @Controller('/n')
    @Throttle({ short: { limit: 1 } })
    @SkipThrottle({ long: true })
    class Named {
      @Get('/a')
      a() {
        return 'a';
      }

      @Get('/b')
      @Throttle({ short: { limit: 2 } })
      @SkipThrottle({ long: false })
      b() {
        return 'b';
      }
    }
    @Controller('/s')
    @SkipThrottle()
    class Skipped {
      @Get('/off')
      off() {
        return 'off';
      }

      @Get('/on')
      @SkipThrottle(false)
      on() {
        return 'on';
      }
    }
    const app = await makeApp(
      {
        throttlers: [
          { name: 'short', limit: 10, ttl: seconds(1) },
          { name: 'long', limit: 100, ttl: minutes(1) },
        ],
        storage: new MemoryThrottlerStorage(),
      },
      [Named, Skipped],
    );
    const a = await app.handle('/n/a');

    expect(a.headers.get('ratelimit-policy')).toBe('1;w=1'); // long skipped by the class
    const b = await app.handle('/n/b');

    expect(b.headers.get('ratelimit-policy')).toBe('2;w=1, 100;w=60');
    expect((await app.handle('/s/off')).headers.get('ratelimit-policy')).toBeNull();
    expect((await app.handle('/s/on')).headers.get('ratelimit-policy')).toBe('10;w=1, 100;w=60');
  });

  test('limits can be computed per request', async () => {
    @Controller('/plan')
    class Plan {
      @Get('/')
      @Throttle({ default: { limit: (ctx) => (ctx.headers.get('x-plan') === 'pro' ? 3 : 1) } })
      index() {
        return 'ok';
      }
    }
    const app = await makeApp(
      {
        throttlers: [{ limit: 10, ttl: minutes(1) }],
        storage: new MemoryThrottlerStorage(),
        trustProxy: 1,
      },
      [Plan],
    );
    const pro = from('9.9.9.9', { 'x-plan': 'pro' });
    const res = await app.handle('/plan', pro);

    expect(res.headers.get('ratelimit-limit')).toBe('3');
    expect((await app.handle('/plan', pro)).status).toBe(200);
    expect((await app.handle('/plan', pro)).status).toBe(200);
    expect((await app.handle('/plan', pro)).status).toBe(429);
    const free = from('8.8.8.8');

    expect((await app.handle('/plan', free)).headers.get('ratelimit-limit')).toBe('1');
    expect((await app.handle('/plan', free)).status).toBe(429);
  });

  test('skipIf at module and throttler level', async () => {
    const app = await makeApp({
      throttlers: [
        { name: 'a', limit: 1, ttl: minutes(1), skipIf: (ctx) => ctx.headers.has('x-skip-a') },
        { name: 'b', limit: 2, ttl: minutes(1) },
      ],
      storage: new MemoryThrottlerStorage(),
      skipIf: (ctx) => ctx.headers.get('x-internal') === '1',
    });

    for (let i = 0; i < 5; i++) {
      expect((await app.handle('/a', { headers: { 'x-internal': '1' } })).status).toBe(200);
    }

    const r = await app.handle('/a', { headers: { 'x-skip-a': '1' } });

    expect(r.headers.get('ratelimit-policy')).toBe('2;w=60');
    expect((await app.handle('/a')).status).toBe(200); // a: 1st hit; b: 2nd
    expect((await app.handle('/a', { headers: { 'x-skip-a': '1' } })).status).toBe(429); // b: 3rd
  });

  test('a custom getTracker keys by user instead of IP', async () => {
    const app = await makeApp({
      throttlers: [{ limit: 1, ttl: minutes(1) }],
      storage: new MemoryThrottlerStorage(),
      getTracker: (ctx) => ctx.headers.get('x-user') ?? undefined,
    });

    expect((await app.handle('/a', { headers: { 'x-user': 'u1' } })).status).toBe(200);
    expect((await app.handle('/a', { headers: { 'x-user': 'u1' } })).status).toBe(429);
    expect((await app.handle('/a', { headers: { 'x-user': 'u2' } })).status).toBe(200);
    // Undefined falls back to the IP ('unknown' in app.handle()).
    expect((await app.handle('/a')).status).toBe(200);
    expect((await app.handle('/a')).status).toBe(429);
  });

  test('an async getTracker works too', async () => {
    const app = await makeApp({
      throttlers: [{ limit: 1, ttl: minutes(1) }],
      storage: new MemoryThrottlerStorage(),
      getTracker: async (ctx) => ctx.headers.get('x-user') ?? undefined,
    });

    expect((await app.handle('/a', { headers: { 'x-user': 'u1' } })).status).toBe(200);
    expect((await app.handle('/a', { headers: { 'x-user': 'u1' } })).status).toBe(429);
  });

  test('subclassing ThrottlerGuard overrides getTracker and generateKey', async () => {
    const keys: string[] = [];

    class KeyedGuard extends ThrottlerGuard {
      protected override getTracker(ctx: Context) {
        return ctx.headers.get('x-api-key') ?? super.getTracker(ctx);
      }
      protected override generateKey(ctx: Context, tracker: string, name: string) {
        const key = `${name}:${tracker}`; // one budget across all routes

        keys.push(key);

        return key;
      }
    }
    const app = await makeApp(
      { throttlers: [{ limit: 2, ttl: minutes(1) }], storage: new MemoryThrottlerStorage() },
      [AController],
      KeyedGuard,
    );
    const key = { headers: { 'x-api-key': 'k1' } };

    expect((await app.handle('/a', key)).status).toBe(200);
    expect((await app.handle('/a/raw', key)).status).toBe(200);
    expect((await app.handle('/a', key)).status).toBe(429);
    expect(keys).toEqual(['default:k1', 'default:k1', 'default:k1']);
  });

  test('stays synchronous with the memory store and a sync tracker', async () => {
    const app = await makeApp({
      throttlers: [{ limit: 1, ttl: minutes(1) }],
      storage: new MemoryThrottlerStorage(),
    });

    await app.init();
    const guard = app.get(ThrottlerGuard);
    const route = {
      controller: AController,
      handler: 'index',
      method: 'GET',
      path: '/a',
      metadata: new Map(),
    };
    // A Context stand-in: the guard reads route, req, server and header().
    const fake = {
      route,
      headers: new Headers(),
      req: new Request('http://localhost/a'),
      server: { requestIP: () => ({ address: '::ffff:10.0.0.1', family: 'IPv6', port: 1 }) },
      header() {
        return this;
      },
    } as unknown as Context;

    expect(guard.canActivate(fake)).toBe(true);
    expect(() => guard.canActivate(fake)).toThrow(ThrottlerException);
  });

  test('429s go through exception filters like any HttpException', async () => {
    @Catch(HttpException)
    class Shape {
      catch(error: HttpException) {
        return Response.json({ error: error.status }, { status: error.status });
      }
    }
    const app = await makeApp({
      throttlers: [{ limit: 0, ttl: minutes(1) }],
      storage: new MemoryThrottlerStorage(),
    });

    app.useGlobalFilters(Shape);
    const res = await app.handle('/a');

    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ error: 429 });
  });

  test('@UseGuards(ThrottlerGuard) on one controller only', async () => {
    @Controller('/guarded')
    @UseGuards(ThrottlerGuard)
    class Guarded {
      @Get('/')
      index() {
        return 'ok';
      }
    }
    @Module({
      imports: [ThrottlerModule.forRoot([{ limit: 1, ttl: minutes(1) }])],
      controllers: [Guarded, AController],
    })
    class M {}
    const app = await Bunavel.create(M);

    expect((await app.handle('/guarded')).status).toBe(200);
    expect((await app.handle('/guarded')).status).toBe(429);
    expect((await app.handle('/a')).status).toBe(200);
    expect((await app.handle('/a')).status).toBe(200);
  });

  test('warns once per route about @Throttle names that are not configured', async () => {
    @Controller('/typo')
    class Typo {
      @Get('/')
      @Throttle({ shrot: { limit: 1 } })
      index() {
        return 'ok';
      }
    }
    const warn = spyOn(console, 'warn').mockImplementation(() => {});

    try {
      const app = await makeApp(
        {
          throttlers: [{ name: 'short', limit: 5, ttl: 1000 }],
          storage: new MemoryThrottlerStorage(),
        },
        [Typo],
      );

      await app.handle('/typo');
      await app.handle('/typo');
      const calls = warn.mock.calls.filter((c) => String(c[0]).includes("'shrot'"));

      expect(calls.length).toBe(1);
    } finally {
      warn.mockRestore();
    }
  });

  test('a custom storage is used as given, sync or async', async () => {
    const seen: Array<[string, number]> = [];

    class Spy implements ThrottlerStorage {
      async increment(key: string, ttl: number): Promise<ThrottlerRecord> {
        seen.push([key, ttl]);

        return { totalHits: seen.length, timeToExpire: ttl };
      }
    }
    const app = await makeApp({
      throttlers: [{ limit: 1, ttl: 5000 }],
      storage: new Spy(),
      trustProxy: 1,
    });

    expect((await app.handle('/a', from('3.3.3.3'))).status).toBe(200);
    expect((await app.handle('/a', from('3.3.3.3'))).status).toBe(429);
    expect(seen[0]).toEqual(['default:GET:/a:3.3.3.3', 5000]);
  });

  test('keys by the real socket address over listen(), with IPv4-mapped addresses unmapped', async () => {
    const keys: string[] = [];

    class Spy implements ThrottlerStorage {
      increment(key: string, ttl: number): ThrottlerRecord {
        keys.push(key);

        return { totalHits: 1, timeToExpire: ttl };
      }
    }
    const app = await makeApp({ throttlers: [{ limit: 5, ttl: 1000 }], storage: new Spy() });
    const server = await listenLocal(app);

    try {
      const res = await fetch(`http://127.0.0.1:${server.port}/a`, {
        headers: { 'x-forwarded-for': '6.6.6.6' }, // ignored: trustProxy is off
      });

      expect(res.status).toBe(200);
      expect(keys).toEqual(['default:GET:/a:127.0.0.1']);
    } finally {
      await app.close();
    }
  });

  test('forRootAsync builds options from injected providers', async () => {
    const store = new MemoryThrottlerStorage();

    @Module({
      imports: [
        ThrottlerModule.forRootAsync({
          useFactory: async () => ({ throttlers: [{ limit: 1, ttl: 1000 }], storage: store }),
        }),
      ],
      controllers: [AController],
    })
    class M {}
    const app = await Test.createTestingModule(M).compile();

    app.useGlobalGuards(ThrottlerGuard);
    expect(app.get(ThrottlerStorage)).toBe(store);
    expect((await app.handle('/a')).status).toBe(200);
    expect((await app.handle('/a')).status).toBe(429);
  });

  test('a method-level @SkipThrottle wins over the class-level one', async () => {
    @Controller('/p1')
    @SkipThrottle({ short: true })
    class NamedClassSkip {
      @Get('/')
      @SkipThrottle(false)
      index() {
        return 'ok';
      }
    }
    @Controller('/p2')
    @SkipThrottle({ short: false })
    class NamedClassKeep {
      @Get('/')
      @SkipThrottle()
      index() {
        return 'ok';
      }
    }
    @Controller('/p3')
    @SkipThrottle()
    class AllClassSkip {
      @Get('/')
      @SkipThrottle({ short: false })
      index() {
        return 'ok';
      }
    }
    @Controller('/p4')
    @SkipThrottle(false)
    class AllClassKeep {
      @Get('/')
      @SkipThrottle({ long: true })
      index() {
        return 'ok';
      }
    }
    const app = await makeApp(
      {
        throttlers: [
          { name: 'short', limit: 10, ttl: seconds(1) },
          { name: 'long', limit: 100, ttl: minutes(1) },
        ],
        storage: new MemoryThrottlerStorage(),
      },
      [NamedClassSkip, NamedClassKeep, AllClassSkip, AllClassKeep],
    );
    const policy = async (path: string) => (await app.handle(path)).headers.get('ratelimit-policy');

    // Class skips 'short', method re-enables everything.
    expect(await policy('/p1')).toBe('10;w=1, 100;w=60');
    // Class keeps 'short', method skips everything.
    expect(await policy('/p2')).toBeNull();
    // Class skips everything, method re-enables 'short' only.
    expect(await policy('/p3')).toBe('10;w=1');
    // Class keeps everything, method skips 'long'.
    expect(await policy('/p4')).toBe('10;w=1');
  });

  test('a limit function that returns an invalid value fails closed with a 500', async () => {
    let value: unknown;

    @Controller('/bad-limit')
    class BadLimit {
      @Get('/')
      @Throttle({ default: { limit: () => value as number } })
      index() {
        return 'ok';
      }
    }
    const app = await makeApp(
      { throttlers: [{ limit: 10, ttl: minutes(1) }], storage: new MemoryThrottlerStorage() },
      [BadLimit],
    );
    const logged: unknown[] = [];

    app.onUnhandledError = (e) => logged.push(e);

    for (const bad of [undefined, Number.NaN, -1, 1.5, '5', Infinity]) {
      value = bad;
      expect((await app.handle('/bad-limit')).status).toBe(500);
    }

    expect(String(logged[0])).toContain('expected an integer >= 0');
    value = 0; // allowed: blocks everything
    expect((await app.handle('/bad-limit')).status).toBe(429);
    value = 5;
    expect((await app.handle('/bad-limit')).status).toBe(200);
  });

  test('rejects bad options at boot', () => {
    const bad = (o: Parameters<typeof ThrottlerModule.forRoot>[0]) => () =>
      ThrottlerModule.forRoot(o) as DynamicModule;

    expect(bad([])).toThrow(/at least one throttler/);
    expect(bad([{ limit: 1, ttl: 0 }])).toThrow(/ttl/);
    expect(bad([{ limit: -1, ttl: 10 }])).toThrow(/limit/);
    expect(bad([{ limit: 1.5, ttl: 10 }])).toThrow(/limit/);
    expect(
      bad([
        { limit: 1, ttl: 10 },
        { limit: 2, ttl: 20 },
      ]),
    ).toThrow(/duplicate/);
    expect(bad({ throttlers: [{ limit: 1, ttl: 10 }], ipv6Subnet: 0 })).toThrow(/ipv6Subnet/);
    expect(bad({ throttlers: [{ limit: 1, ttl: 10 }], trustProxy: -1 })).toThrow(/trustProxy/);
    expect(() => Throttle({ default: { ttl: -5 } })).toThrow(/ttl/);
    expect(() => Throttle({})).toThrow(/at least one/);
  });
});

describe('MemoryThrottlerStorage', () => {
  test('counts per key in fixed windows', () => {
    const c = clock();
    const store = new MemoryThrottlerStorage({ now: c.now });

    expect(store.increment('k', 1000)).toEqual({ totalHits: 1, timeToExpire: 1000 });
    c.advance(400);
    expect(store.increment('k', 1000)).toEqual({ totalHits: 2, timeToExpire: 600 });
    expect(store.increment('other', 1000)).toEqual({ totalHits: 1, timeToExpire: 1000 });
    c.advance(600);
    expect(store.increment('k', 1000)).toEqual({ totalHits: 1, timeToExpire: 1000 });
  });

  test('drops expired windows as new ones start', () => {
    const c = clock();
    const store = new MemoryThrottlerStorage({ now: c.now });

    for (let i = 0; i < 100; i++) store.increment(`k${i}`, 1000);

    expect(store.size).toBe(100);
    c.advance(1000);
    store.increment('fresh', 1000);
    expect(store.size).toBe(1);
  });

  test('with mixed ttls, expired windows go before live ones at capacity', () => {
    const c = clock();
    const store = new MemoryThrottlerStorage({ maxKeys: 3, now: c.now });

    store.increment('long', 60_000);
    store.increment('long', 60_000);
    store.increment('s1', 1_000);
    store.increment('s2', 1_000);
    c.advance(1_000); // s1 and s2 have expired; 'long' has not
    store.increment('s3', 1_000);
    store.increment('s4', 1_000);
    expect(store.size).toBe(3);
    expect(store.increment('long', 60_000).totalHits).toBe(3);
  });

  test('at capacity with every window live, the one that started earliest goes first', () => {
    const c = clock();
    const store = new MemoryThrottlerStorage({ maxKeys: 2, now: c.now });

    store.increment('long', 60_000);
    c.advance(10);
    store.increment('short', 1_000);
    c.advance(10);
    store.increment('mid', 10_000); // over capacity: 'long' started first
    expect(store.size).toBe(2);
    expect(store.increment('short', 1_000).totalHits).toBe(2);
    expect(store.increment('mid', 10_000).totalHits).toBe(2);
    expect(store.increment('long', 60_000).totalHits).toBe(1); // restarted
  });

  test('the window being counted is never the one evicted (burst limits still fire at capacity)', () => {
    const c = clock();
    const store = new MemoryThrottlerStorage({ maxKeys: 3, now: c.now });

    for (const k of ['a', 'b', 'c']) store.increment(`long:${k}`, 3_600_000);

    c.advance(10);
    const hits = [1, 2, 3, 4, 5].map(() => store.increment('short:a', 1_000).totalHits);

    expect(hits).toEqual([1, 2, 3, 4, 5]);
    expect(store.size).toBe(3);
    // Short windows don't just evict each other: the oldest long window made room.
    c.advance(10);
    store.increment('short:b', 1_000);
    expect(store.increment('short:a', 1_000).totalHits).toBe(6);
    expect(store.size).toBe(3);
  });

  test('stays fast with many live windows (amortized O(1) per new window)', () => {
    const store = new MemoryThrottlerStorage(); // default maxKeys: 100_000
    const start = performance.now();

    for (let i = 0; i < 200_000; i++) store.increment(`k${i}`, 60_000);

    const evicting = performance.now() - start;

    expect(store.size).toBe(100_000);
    // Generous bound: about 60 ms on a laptop; the old Map-iterator version took seconds.
    expect(evicting).toBeLessThan(1_500);

    let n = 0;
    const expiring = new MemoryThrottlerStorage({ now: () => (n += 10) });
    const t = performance.now();

    for (let i = 0; i < 200_000; i++) expiring.increment(`k${i}`, 1_000);

    expect(performance.now() - t).toBeLessThan(1_500);
    expect(expiring.size).toBeLessThanOrEqual(101);
  });

  test('never holds more than maxKeys', () => {
    const store = new MemoryThrottlerStorage({ maxKeys: 10, now: clock().now });

    for (let i = 0; i < 1000; i++) store.increment(`k${i}`, 60_000);

    expect(store.size).toBe(10);
    // The newest survive; the oldest were evicted (their counts restart).
    expect(store.increment('k999', 60_000).totalHits).toBe(2);
    expect(store.increment('k0', 60_000).totalHits).toBe(1);
    expect(() => new MemoryThrottlerStorage({ maxKeys: 0 })).toThrow(RangeError);
  });
});

describe('client IP', () => {
  const ctxFor = (headers: Record<string, string>, address: string | null = '10.0.0.9') =>
    ({
      req: new Request('http://localhost/', { headers }),
      server: { requestIP: () => (address === null ? null : { address, family: 'IPv4', port: 1 }) },
    }) as unknown as Context;

  test('normalizeIp unmaps IPv4-mapped IPv6 and groups IPv6 by subnet', () => {
    expect(normalizeIp('::ffff:127.0.0.1')).toBe('127.0.0.1');
    expect(normalizeIp('::FFFF:7f00:1')).toBe('127.0.0.1');
    expect(normalizeIp('0:0:0:0:0:ffff:10.1.2.3')).toBe('10.1.2.3');
    expect(normalizeIp('203.0.113.7')).toBe('203.0.113.7');
    expect(normalizeIp('2001:db8:1:2:3:4:5:6')).toBe('2001:db8:1:2::/64');
    expect(normalizeIp('2001:db8:1:2::9')).toBe('2001:db8:1:2::/64');
    expect(normalizeIp('2001:db8:1:2ff::1', 56)).toBe('2001:db8:1:200::/56');
    expect(normalizeIp('2001:db8:1:2::9', 48)).toBe('2001:db8:1::/48');
    expect(normalizeIp('2001:DB8::1', false)).toBe('2001:db8::1');
    expect(normalizeIp('fe80::1%en0')).toBe('fe80::/64');
    expect(normalizeIp('::1')).toBe('::/64');
    expect(normalizeIp('64:ff9b::192.0.2.1')).toBe('64:ff9b::/64');
    expect(normalizeIp('not:an:ip:::')).toBe('not:an:ip:::');
    // Canonical (RFC 5952) form without a subnet, so spellings of one address share a key.
    expect(normalizeIp('2001:0DB8:0000:0000:0000:0000:0000:0001', false)).toBe('2001:db8::1');
    expect(normalizeIp('2001:db8:0:0:1:0:0:1', 128)).toBe('2001:db8::1:0:0:1');
    expect(normalizeIp('2001:db8:0:1:1:1:1:1', false)).toBe('2001:db8:0:1:1:1:1:1');
    expect(normalizeIp('0:0:0:0:0:0:0:1', false)).toBe('::1');
    expect(normalizeIp('010.001.002.003')).toBe('10.1.2.3');
  });

  test('ignores proxy headers unless trustProxy is set', () => {
    const ctx = ctxFor({ 'x-forwarded-for': '6.6.6.6', 'cf-connecting-ip': '7.7.7.7' });

    expect(clientIp(ctx)).toBe('10.0.0.9');
  });

  test('trustProxy: n takes the n-th X-Forwarded-For entry from the right', () => {
    const xff = { 'x-forwarded-for': 'spoofed, 1.2.3.4, 10.0.0.2' };

    expect(clientIp(ctxFor(xff), { trustProxy: 1 })).toBe('10.0.0.2');
    expect(clientIp(ctxFor(xff), { trustProxy: true })).toBe('10.0.0.2');
    expect(clientIp(ctxFor(xff), { trustProxy: 2 })).toBe('1.2.3.4');
    // Fewer entries than proxies: none can be trusted, use the socket.
    expect(clientIp(ctxFor({ 'x-forwarded-for': '1.2.3.4' }), { trustProxy: 2 })).toBe('10.0.0.9');
    // Garbage in the trusted slot: the socket.
    expect(clientIp(ctxFor({ 'x-forwarded-for': 'x<script>' }), { trustProxy: 1 })).toBe(
      '10.0.0.9',
    );
    expect(clientIp(ctxFor({}), { trustProxy: 1 })).toBe('10.0.0.9');
    expect(clientIp(ctxFor({ 'x-forwarded-for': '2001:db8::1' }), { trustProxy: 1 })).toBe(
      '2001:db8::/64',
    );
  });

  test('forwarded values lose their port and must parse as an IP address', () => {
    const one = (v: string) => clientIp(ctxFor({ 'x-forwarded-for': v }), { trustProxy: 1 });

    expect(one('1.2.3.4:8080')).toBe('1.2.3.4');
    expect(one('[2001:db8::1]:443')).toBe('2001:db8::/64');
    expect(one('[2001:db8::1]')).toBe('2001:db8::/64');
    expect(
      clientIp(ctxFor({ 'x-forwarded-for': '[2001:db8::1]:443' }), {
        trustProxy: 1,
        ipv6Subnet: false,
      }),
    ).toBe('2001:db8::1');

    for (const bad of [
      '1.2.3',
      '1.2.3.256',
      '1.2.3.4.5',
      ':::',
      'dead::beef::1',
      '[::1',
      '[::1]:x',
      'abc',
      '1.2.3.4:',
      '12345',
    ]) {
      expect(one(bad)).toBe('10.0.0.9');
    }

    expect(
      clientIp(ctxFor({ 'cf-connecting-ip': 'garbage' }), {
        trustProxy: { header: 'cf-connecting-ip' },
      }),
    ).toBe('10.0.0.9');
  });

  test('trustProxy: { header } reads a single-value CDN header', () => {
    const opts = { trustProxy: { header: 'cf-connecting-ip' } };

    expect(clientIp(ctxFor({ 'cf-connecting-ip': ' 7.7.7.7 ' }), opts)).toBe('7.7.7.7');
    expect(clientIp(ctxFor({}), opts)).toBe('10.0.0.9');
  });

  test('undefined without any address', () => {
    expect(clientIp(ctxFor({}, null))).toBeUndefined();
  });
});

describe('RedisThrottlerStorage timeouts', () => {
  test('a Redis that does not answer fails the request fast (closed), not after ~30 s', async () => {
    const stalled = { send: () => new Promise<never>(() => {}) } as unknown as RedisClient;
    const store = new RedisThrottlerStorage(stalled, { timeout: 50 });
    const start = performance.now();

    await expect(store.increment('k', 1000)).rejects.toThrow(/no reply from Redis within 50ms/);
    expect(performance.now() - start).toBeLessThan(500);

    const app = await makeApp({ throttlers: [{ limit: 5, ttl: 1000 }], storage: store });
    const logged: unknown[] = [];

    app.onUnhandledError = (e) => logged.push(e);
    expect((await app.handle('/a')).status).toBe(500);
    expect(logged.length).toBe(1);
  });

  test('an unreachable Redis also fails within the timeout', async () => {
    const down = new RedisClient('redis://127.0.0.1:1', { connectionTimeout: 60_000 });

    try {
      const store = new RedisThrottlerStorage(down, { timeout: 100 });
      const start = performance.now();

      await expect(store.increment('k', 1000)).rejects.toThrow();
      expect(performance.now() - start).toBeLessThan(1000);
    } finally {
      down.close();
    }
  });

  test('timeout 0 disables it; negative values are rejected', async () => {
    const quick = {
      send: async () => [1, 1000],
    } as unknown as RedisClient;

    expect(await new RedisThrottlerStorage(quick, { timeout: 0 }).increment('k', 1000)).toEqual({
      totalHits: 1,
      timeToExpire: 1000,
    });
    expect(() => new RedisThrottlerStorage(quick, { timeout: -1 })).toThrow(RangeError);
  });
});

const REDIS_URL = process.env.TEST_REDIS_URL;

if (process.env.TEST_REQUIRE_SERVICES && !REDIS_URL)
  throw new Error('TEST_REDIS_URL is required when TEST_REQUIRE_SERVICES is set');

describe.skipIf(!REDIS_URL)('RedisThrottlerStorage against a real Redis', () => {
  const prefix = `bunavel-test:${Bun.randomUUIDv7()}:`;

  test('counts atomically under concurrency and sets the expiry once', async () => {
    const client = new RedisClient(REDIS_URL);

    try {
      const store = new RedisThrottlerStorage(client, { prefix });
      const results = await Promise.all(
        Array.from({ length: 50 }, () => store.increment('burst', 10_000)),
      );

      expect(results.map((r) => r.totalHits).sort((a, b) => a - b)).toEqual(
        Array.from({ length: 50 }, (_, i) => i + 1),
      );

      for (const r of results) {
        expect(r.timeToExpire).toBeGreaterThan(9_000);
        expect(r.timeToExpire).toBeLessThanOrEqual(10_000);
      }

      const pttl = Number(await client.send('PTTL', [`${prefix}burst`]));

      expect(pttl).toBeGreaterThan(9_000);
    } finally {
      client.close();
    }
  });

  test('a window ends after its ttl', async () => {
    const client = new RedisClient(REDIS_URL);

    try {
      const store = new RedisThrottlerStorage(client, { prefix });

      expect((await store.increment('short', 50)).totalHits).toBe(1);
      expect((await store.increment('short', 50)).totalHits).toBe(2);
      await Bun.sleep(80);
      expect((await store.increment('short', 50)).totalHits).toBe(1);
    } finally {
      client.close();
    }
  });

  test('reloads the script after SCRIPT FLUSH (NOSCRIPT → EVAL)', async () => {
    const client = new RedisClient(REDIS_URL);

    try {
      const store = new RedisThrottlerStorage(client, { prefix });

      await store.increment('flush', 10_000);
      await client.send('SCRIPT', ['FLUSH']);
      expect((await store.increment('flush', 10_000)).totalHits).toBe(2);
      expect((await store.increment('flush', 10_000)).totalHits).toBe(3);
    } finally {
      client.close();
    }
  });

  test('two app instances share one limit through RedisModule', async () => {
    const boot = async () => {
      @Module({
        imports: [
          RedisModule.forRoot(REDIS_URL!),
          ThrottlerModule.forRootAsync({
            inject: [Redis],
            useFactory: (redis: Redis) => ({
              throttlers: [{ limit: 3, ttl: minutes(1) }],
              storage: new RedisThrottlerStorage(redis, { prefix: `${prefix}shared:` }),
              trustProxy: 1,
            }),
          }),
        ],
        controllers: [AController],
      })
      class M {}
      const app = await Bunavel.create(M);

      app.useGlobalGuards(ThrottlerGuard);

      return app;
    };

    const [one, two] = [await boot(), await boot()];

    try {
      expect((await one.handle('/a', from('4.4.4.4'))).status).toBe(200);
      expect((await two.handle('/a', from('4.4.4.4'))).status).toBe(200);
      const third = await one.handle('/a', from('4.4.4.4'));

      expect(third.headers.get('ratelimit-remaining')).toBe('0');
      const fourth = await two.handle('/a', from('4.4.4.4'));

      expect(fourth.status).toBe(429);
      expect(Number(fourth.headers.get('retry-after'))).toBeGreaterThan(50);
    } finally {
      await one.close();
      await two.close();
    }
  });
});
