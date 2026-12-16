// cors({ vary }), and module cors() headers on errors thrown by app.use() middleware before it.
import { describe, expect, test } from 'bun:test';
import {
  BadRequestException,
  Bunavel,
  Controller,
  Get,
  Module,
  cors,
  securityHeaders,
  type ConfiguresMiddleware,
  type MiddlewareConsumer,
  type MiddlewareFunction,
} from 'bunavel';
import { APP, app, preflight } from './fixtures/cors';

describe('cors({ vary })', () => {
  test('the fields join Vary on responses, preflights and refused origins, each once', async () => {
    const a = await app({
      origin: [APP],
      vary: ['Access-Control-Request-Method', 'access-control-request-headers'],
    });
    const res = await a.handle('/api/items', { headers: { origin: APP } });

    expect(res.headers.get('vary')).toBe(
      'Origin, Access-Control-Request-Method, access-control-request-headers',
    );
    const pre = await preflight(a, '/api/items', APP, 'POST', 'x-key');

    // cors() adds Access-Control-Request-Headers itself on a preflight: listed once.
    expect(pre.headers.get('vary')).toBe(
      'Origin, Access-Control-Request-Method, access-control-request-headers',
    );
    const refused = await a.handle('/api/items', { headers: { origin: 'https://evil.com' } });

    expect(refused.headers.get('access-control-allow-origin')).toBeNull();
    expect(refused.headers.get('vary')).toContain('Access-Control-Request-Method');
  });

  test('a fixed origin: one comma-separated string works too, on errors and 404s', async () => {
    const a = await app({ vary: 'Accept-Language, X-Tenant' });
    const failed = await a.handle('/api/items', { method: 'POST', headers: { origin: APP } });

    expect(failed.status).toBe(400);
    expect(failed.headers.get('vary')).toBe('Accept-Language, X-Tenant');
    const missing = await a.handle('/nope', { headers: { origin: APP } });

    expect(missing.headers.get('vary')).toBe('Accept-Language, X-Tenant');
    expect(missing.headers.get('access-control-allow-origin')).toBe('*');
  });

  test("an existing Vary is kept; '*' replaces the list", async () => {
    const own: MiddlewareFunction = (_ctx, next) => {
      const res = next() as Response;

      res.headers.set('vary', 'Accept-Encoding');

      return res;
    };

    // Registered after enableCors(): it runs inside cors(), which sees its Vary.
    const a = (await app({ origin: [APP], vary: 'X-Tenant' })).use(own);
    const res = await a.handle('/api/items', { headers: { origin: APP } });

    expect(res.headers.get('vary')).toBe('Accept-Encoding, Origin, X-Tenant');
    const star = await (await app({ vary: '*' })).handle('/api/items');

    expect(star.headers.get('vary')).toBe('*');
  });

  test('anything but header names fails at boot', () => {
    expect(() => cors({ vary: ['Accept Language'] })).toThrow('vary holds header names');
    expect(() => cors({ vary: [42 as unknown as string] })).toThrow('vary holds header names');
    expect(() => cors({ vary: '**' })).toThrow('vary holds header names');
  });
});

describe('module cors() on errors from app.use() middleware', () => {
  @Controller('/api')
  class Api {
    @Get('/items')
    items() {
      return [1];
    }
  }

  @Controller('/web')
  class Web {
    @Get('/page')
    page() {
      return 'page';
    }
  }

  @Module({ controllers: [Api, Web] })
  class M implements ConfiguresMiddleware {
    configure(consumer: MiddlewareConsumer) {
      consumer.apply(cors({ origin: [APP] })).forRoutes('/api/*');
    }
  }

  const trustHosts: MiddlewareFunction = (ctx, next) => {
    if (ctx.req.headers.get('x-host') === 'evil') throw new BadRequestException('Bad request.');

    return next();
  };

  async function make() {
    const a = await Bunavel.create(M);

    return a.use(securityHeaders({ contentSecurityPolicy: false }), trustHosts);
  }

  test('a global middleware throws first: the error still gets the CORS headers', async () => {
    const a = await make();
    const res = await a.handle('/api/items', { headers: { origin: APP, 'x-host': 'evil' } });

    expect(res.status).toBe(400);
    expect(res.headers.get('access-control-allow-origin')).toBe(APP);
    expect(res.headers.get('vary')).toBe('Origin');
    // Earlier header middleware still adds its own.
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });

  test('also on the 404 and 405 of paths it covers, not on others', async () => {
    const a = await make();
    const headers = { origin: APP, 'x-host': 'evil' };
    const missing = await a.handle('/api/nope', { headers });

    expect(missing.status).toBe(400);
    expect(missing.headers.get('access-control-allow-origin')).toBe(APP);
    const wrong = await a.handle('/api/items', { method: 'DELETE', headers: { origin: APP } });

    expect(wrong.status).toBe(405);
    expect(wrong.headers.get('access-control-allow-origin')).toBe(APP);
    const web = await a.handle('/web/page', { headers });

    expect(web.status).toBe(400);
    expect(web.headers.get('access-control-allow-origin')).toBeNull();
  });

  test('when cors() ran, its headers are set once', async () => {
    const a = await make();
    const res = await a.handle('/api/items', { headers: { origin: APP } });

    expect(res.status).toBe(200);
    expect(res.headers.get('access-control-allow-origin')).toBe(APP);
    expect(res.headers.get('vary')).toBe('Origin');
  });
});
