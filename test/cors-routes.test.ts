import { describe, expect, test } from 'bun:test';
import {
  BadRequestException,
  Bunavel,
  Controller,
  Cors,
  cors,
  Delete,
  Get,
  Module,
  Options,
  type ConfiguresMiddleware,
  type MiddlewareConsumer,
  type RouteDefinition,
} from 'bunavel';
import { CORS_OPTIONS } from '../packages/http/src/http/cors/cors.constants';
import { corsRouteLookup } from '../packages/http/src/http/cors/cors-routes';
import { Api, APP, app, preflight } from './fixtures/cors';

describe('@Cors() overrides and the middleware order', () => {
  test('@Cors() overrides a route and a controller, preflights included; @Cors(false) turns it off', async () => {
    const a = await app({ origin: APP });
    const partner = 'https://partner.example.com';
    const pre = await preflight(a, '/api/items/7', partner, 'DELETE');

    expect(pre.headers.get('access-control-allow-origin')).toBe(partner);
    expect(pre.headers.get('access-control-allow-credentials')).toBe('true');
    expect(pre.headers.get('access-control-max-age')).toBe('60');
    const del = await a.handle('/api/items/7', { method: 'DELETE', headers: { origin: partner } });

    expect(del.headers.get('access-control-allow-origin')).toBe(partner);
    // A more specific route without @Cors() keeps the app's options.
    const me = await preflight(a, '/api/items/me', partner, 'GET');

    expect(me.headers.get('access-control-allow-origin')).toBe(APP);
    expect(me.headers.get('access-control-max-age')).toBeNull();
    const hidden = await a.handle('/api/private', { headers: { origin: APP } });

    expect(hidden.headers.get('access-control-allow-origin')).toBeNull();
    const open = await a.handle('/open', { headers: { origin: 'https://any.test' } });

    expect(open.headers.get('access-control-allow-origin')).toBe('https://any.test');
    expect(open.headers.get('access-control-expose-headers')).toBe('x-total');
    expect(open.headers.get('vary')).toBe('Origin');
  });

  test('a @Cors() that conflicts with the app options fails the boot, naming the route', async () => {
    @Controller('/x')
    class X {
      @Cors({ credentials: true })
      @Get('/creds')
      creds() {
        return 'x';
      }
    }
    @Module({ controllers: [X] })
    class M {}
    const a = (await Bunavel.create(M)).enableCors(); // origin '*'

    await expect(a.init()).rejects.toThrow(
      "@Cors() on GET /x/creds: origin '*' can't be combined with credentials",
    );
    const ok = (await Bunavel.create(M)).enableCors({ origin: APP });
    const res = await ok.handle('/x/creds', { headers: { origin: APP } });

    expect(res.headers.get('access-control-allow-credentials')).toBe('true');
  });

  test('runs before middleware registered earlier, so their errors get the headers', async () => {
    const a = await app({ origin: APP }, (x) =>
      x.use(() => {
        throw new BadRequestException('refused early');
      }),
    );
    const res = await a.handle('/api/items', { headers: { origin: APP } });

    expect(res.status).toBe(400);
    expect(res.headers.get('access-control-allow-origin')).toBe(APP);
  });

  test('a route for every method takes preflights for any method', () => {
    const defs = [
      {
        kind: 'mount',
        method: '*',
        path: '/hooks/*',
        controller: undefined,
        handler: 'fetch',
        schemas: undefined,
        guards: [],
        metadata: new Map([[CORS_OPTIONS, { origin: true }]]),
      },
    ] as const;
    const lookup = corsRouteLookup(defs as unknown as RouteDefinition[]);

    expect(lookup('PATCH', '/hooks/a')?.get(CORS_OPTIONS)).toEqual({ origin: true });
    expect(lookup('DELETE', '/hooks/b/c')?.get(CORS_OPTIONS)).toEqual({ origin: true });
    expect(lookup('GET', '/other')).toBeUndefined();
  });

  test('module middleware: cors() on some paths, preflights for paths without OPTIONS routes', async () => {
    @Module({ controllers: [Api] })
    class M implements ConfiguresMiddleware {
      configure(consumer: MiddlewareConsumer) {
        consumer.apply(cors({ origin: APP })).forRoutes('/api/items');
      }
    }
    const a = await Bunavel.create(M);
    const pre = await preflight(a, '/api/items');

    expect(pre.status).toBe(204);
    expect(pre.headers.get('access-control-allow-origin')).toBe(APP);
    const other = await a.handle('/api/private', { headers: { origin: APP } });

    expect(other.headers.get('access-control-allow-origin')).toBeNull();
  });

  test('a scoped cors() is only checked against the routes it serves', async () => {
    @Controller('/')
    class Mixed {
      @Get('/public/logo')
      logo() {
        return 'logo';
      }
      @Cors({ credentials: true })
      @Get('/account')
      account() {
        return 'account';
      }
    }
    @Module({ controllers: [Mixed] })
    class Scoped implements ConfiguresMiddleware {
      configure(consumer: MiddlewareConsumer) {
        consumer.apply(cors({ origin: '*' })).forRoutes('/public/*');
      }
    }
    const ok = await Bunavel.create(Scoped);

    await ok.init(); // the credentials @Cors() is on a route this cors() never serves
    expect(
      (await ok.handle('/public/logo', { headers: { origin: APP } })).headers.get(
        'access-control-allow-origin',
      ),
    ).toBe('*');
    @Module({ controllers: [Mixed] })
    class Covering implements ConfiguresMiddleware {
      configure(consumer: MiddlewareConsumer) {
        consumer.apply(cors({ origin: '*' })).forRoutes('/account');
      }
    }
    const bad = await Bunavel.create(Covering);

    await expect(bad.init()).rejects.toThrow("@Cors() on GET /account: origin '*'");
  });

  test('a route covered only on some paths is checked on first use (500, logged)', async () => {
    @Controller('/files')
    class Files {
      @Cors({ credentials: true })
      @Get('/:bucket/:key')
      file() {
        return 'file';
      }
    }
    @Module({ controllers: [Files] })
    class M implements ConfiguresMiddleware {
      configure(consumer: MiddlewareConsumer) {
        consumer.apply(cors({ origin: '*' })).forRoutes('/files/private/*');
      }
    }
    const a = await Bunavel.create(M);
    const errors: unknown[] = [];

    a.onUnhandledError = (e) => void errors.push(e);
    await a.init();
    expect((await a.handle('/files/public/x', { headers: { origin: APP } })).status).toBe(200);
    expect((await a.handle('/files/private/x', { headers: { origin: APP } })).status).toBe(500);
    expect(String(errors[0])).toContain("origin '*' can't be combined with credentials");
  });

  test('an origin function runs where cors() is registered and sees earlier ctx state', async () => {
    const a = await app(
      { origin: (_origin, ctx) => (ctx.state.get('tenant') === 'acme' ? APP : false) },
      (x) =>
        x.use((ctx, next) => {
          ctx.state.set('tenant', ctx.headers.get('x-tenant'));

          return next();
        }),
    );
    const acme = await a.handle('/api/items', { headers: { origin: APP, 'x-tenant': 'acme' } });

    expect(acme.headers.get('access-control-allow-origin')).toBe(APP);
    const other = await a.handle('/api/items', { headers: { origin: APP, 'x-tenant': 'x' } });

    expect(other.headers.get('access-control-allow-origin')).toBeNull();
  });

  test('a preflight goes through middleware registered before cors(), keeping its headers', async () => {
    const a = await app({ origin: APP }, (x) =>
      x.use((ctx, next) =>
        ctx.headers.get('x-blocked') ? new Response('slow down', { status: 429 }) : next(),
      ),
    );
    const blocked = await preflight(a, '/api/items');

    expect(blocked.status).toBe(204);
    const limited = await a.handle('/api/items', {
      method: 'OPTIONS',
      headers: { origin: APP, 'access-control-request-method': 'POST', 'x-blocked': '1' },
    });

    expect(limited.status).toBe(429);
    expect(limited.headers.get('access-control-allow-origin')).toBe(APP);
    expect(limited.headers.get('access-control-allow-methods')).toBeNull();
  });

  test('an origin function that throws on an early response leaves it as it was, logged once', async () => {
    const logged: unknown[] = [];
    const error = console.error;

    console.error = (...args: unknown[]) => void logged.push(args);

    try {
      const a = await app(
        {
          origin: (_o, ctx) => {
            const tenant = ctx.state.get('tenant') as { origin: string } | undefined;

            return tenant!.origin; // set by middleware that never runs on the early 429
          },
        },
        (x) => x.use(() => new Response('slow down', { status: 429 })),
      );

      for (let i = 0; i < 2; i++) {
        const res = await a.handle('/api/items', { headers: { origin: APP } });

        expect(res.status).toBe(429);
        expect(res.headers.get('access-control-allow-origin')).toBeNull();
      }

      expect(logged.length).toBe(1);
    } finally {
      console.error = error;
    }
  });

  test("an early answer to a preflight uses the target route's @Cors()", async () => {
    const a = await app({ origin: APP, credentials: true }, (x) =>
      x.use(() => new Response('slow down', { status: 429 })),
    );
    const off = await preflight(a, '/api/private', APP, 'GET');

    expect(off.status).toBe(429);
    expect(off.headers.get('access-control-allow-origin')).toBeNull();
    expect(off.headers.get('access-control-allow-credentials')).toBeNull();
    const partner = 'https://partner.example.com';
    const del = await preflight(a, '/api/items/7', partner, 'DELETE');

    expect(del.headers.get('access-control-allow-origin')).toBe(partner);
    expect(del.headers.get('access-control-max-age')).toBeNull(); // not a preflight answer
  });

  test('one cors() shared by two apps matches preflights against each app’s routes', async () => {
    const shared = cors({ origin: APP });

    @Controller('/x')
    class WithCors {
      @Cors({ origin: 'https://a.test' })
      @Get('/')
      x() {
        return 'a';
      }
    }
    @Controller('/x')
    class Plain {
      @Get('/')
      x() {
        return 'b';
      }
    }
    @Module({ controllers: [WithCors] })
    class A {}
    @Module({ controllers: [Plain] })
    class B {}
    const a = (await Bunavel.create(A)).use(shared);
    const b = (await Bunavel.create(B)).use(shared);

    await a.init();
    await b.init(); // compiled last
    const fromA = await preflight(a, '/x', 'https://a.test', 'GET');

    expect(fromA.headers.get('access-control-allow-origin')).toBe('https://a.test');
    const fromB = await preflight(b, '/x', 'https://a.test', 'GET');

    expect(fromB.headers.get('access-control-allow-origin')).toBe(APP);
  });

  test("an @Options() route can't lift a @Cors(false) on the route a preflight asks about", async () => {
    @Controller('/v')
    class V {
      @Cors(false)
      @Delete('/internal')
      del() {
        return 'd';
      }
      @Options('/internal')
      own() {
        return 'own options';
      }
      @Cors(false)
      @Delete('/cats/special')
      special() {
        return 's';
      }
      @Options('/cats/:id')
      sibling() {
        return 'sibling';
      }
      @Delete('/open')
      open() {
        return 'o';
      }
      @Cors({ origin: 'https://options.test' })
      @Options('/open')
      explicit() {
        return 'explicit';
      }
    }
    @Module({ controllers: [V] })
    class M {}
    const a = (await Bunavel.create(M)).use((ctx, next) =>
      ctx.headers.get('x-early') ? new Response(null, { status: 401 }) : next(),
    );

    a.enableCors({ origin: true, credentials: true });

    for (const path of ['/v/internal', '/v/cats/special']) {
      for (const early of [false, true]) {
        const res = await a.handle(path, {
          method: 'OPTIONS',
          headers: {
            origin: APP,
            'access-control-request-method': 'DELETE',
            ...(early && { 'x-early': '1' }),
          },
        });

        expect(res.headers.get('access-control-allow-origin')).toBeNull();
        expect(res.headers.get('access-control-allow-credentials')).toBeNull();
        expect(res.headers.get('access-control-allow-methods')).toBeNull();
      }
    }

    // An @Cors() on the @Options() route itself still wins.
    const explicit = await preflight(a, '/v/open', 'https://options.test', 'DELETE');

    expect(explicit.headers.get('access-control-allow-origin')).toBe('https://options.test');
  });
});
