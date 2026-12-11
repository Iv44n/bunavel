import { afterAll, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Cors, cors, type CorsOptions } from 'bunavel';
import { APP, app, preflight } from './fixtures/cors';
import { jsCalls } from './fixtures/static-files';
import { listenLocal } from './fixtures/listen';

describe('enableCors() / cors()', () => {
  test("defaults: origin '*', preflights answered with 204", async () => {
    const a = await app();
    const res = await a.handle('/api/items', { headers: { origin: APP } });

    expect(res.headers.get('access-control-allow-origin')).toBe('*');
    expect(res.headers.get('vary')).toBeNull();
    const pre = await preflight(a, '/api/items', APP, 'POST', 'content-type, x-key');

    expect(pre.status).toBe(204);
    expect(pre.headers.get('access-control-allow-origin')).toBe('*');
    expect(pre.headers.get('access-control-allow-methods')).toBe('GET,HEAD,PUT,PATCH,POST,DELETE');
    expect(pre.headers.get('access-control-allow-headers')).toBe('content-type, x-key');
    expect(pre.headers.get('vary')).toBe('Access-Control-Request-Headers');
    expect(await pre.text()).toBe('');
  });

  test('a request without Origin: a fixed policy sends its headers, any other varies', async () => {
    const fixed = await app({ origin: APP, credentials: true });
    const res = await fixed.handle('/api/items');

    expect(res.headers.get('access-control-allow-origin')).toBe(APP);
    expect(res.headers.get('access-control-allow-credentials')).toBe('true');
    expect(res.headers.get('vary')).toBeNull();
    const any = await (await app()).handle('/api/items');

    expect(any.headers.get('access-control-allow-origin')).toBe('*');
    const listed = await (await app({ origin: [APP] })).handle('/api/items');

    expect(listed.headers.get('access-control-allow-origin')).toBeNull();
    expect(listed.headers.get('vary')).toBe('Origin');
  });

  test('a list of origins and patterns: allowed ones echoed with Vary: Origin', async () => {
    const a = await app({ origin: [APP, /^https:\/\/[a-z]+\.example\.org$/], credentials: true });
    const ok = await a.handle('/api/items', { headers: { origin: 'https://x.example.org' } });

    expect(ok.headers.get('access-control-allow-origin')).toBe('https://x.example.org');
    expect(ok.headers.get('access-control-allow-credentials')).toBe('true');
    expect(ok.headers.get('vary')).toBe('Origin');
    const no = await a.handle('/api/items', { headers: { origin: 'https://evil.com' } });

    expect(no.headers.get('access-control-allow-origin')).toBeNull();
    expect(no.headers.get('vary')).toBe('Origin');
    expect(await no.json()).toEqual([1, 2]);
    const none = await a.handle('/api/items');

    expect(none.headers.get('vary')).toBe('Origin');
    const pre = await preflight(a, '/api/items', 'https://evil.com');

    expect(pre.status).toBe(204);
    expect(pre.headers.get('access-control-allow-origin')).toBeNull();
  });

  test('origin: true reflects; a function decides (sync or async, or names the origin)', async () => {
    const reflect = await app({ origin: true });
    const r = await reflect.handle('/api/items', { headers: { origin: 'https://a.test' } });

    expect(r.headers.get('access-control-allow-origin')).toBe('https://a.test');
    const fn = await app({
      origin: async (origin) => origin.endsWith('.trusted.test'),
    });
    const yes = await fn.handle('/api/items', { headers: { origin: 'https://x.trusted.test' } });

    expect(yes.headers.get('access-control-allow-origin')).toBe('https://x.trusted.test');
    const no = await fn.handle('/api/items', { headers: { origin: 'https://x.test' } });

    expect(no.headers.get('access-control-allow-origin')).toBeNull();
    const named = await app({ origin: () => APP });
    const n = await named.handle('/api/items', { headers: { origin: 'https://x.test' } });

    expect(n.headers.get('access-control-allow-origin')).toBe(APP);
  });

  test('error responses and 404s get the headers; unknown paths get preflights', async () => {
    const a = await app({ origin: APP, exposedHeaders: ['x-total', 'x-page'] });
    const err = await a.handle('/api/items', { method: 'POST', headers: { origin: APP } });

    expect(err.status).toBe(400);
    expect(err.headers.get('access-control-allow-origin')).toBe(APP);
    expect(err.headers.get('access-control-expose-headers')).toBe('x-total,x-page');
    const missing = await a.handle('/nope', { headers: { origin: APP } });

    expect(missing.status).toBe(404);
    expect(missing.headers.get('access-control-allow-origin')).toBe(APP);
    expect((await preflight(a, '/nope')).status).toBe(204);
  });

  test('options: methods, allowedHeaders, maxAge, optionsSuccessStatus, preflightContinue', async () => {
    const a = await app({
      methods: ['GET', 'POST'],
      allowedHeaders: 'content-type',
      maxAge: 600,
      optionsSuccessStatus: 200,
    });
    const pre = await preflight(a, '/api/items', APP, 'POST', 'x-other');

    expect(pre.status).toBe(200);
    expect(pre.headers.get('access-control-allow-methods')).toBe('GET,POST');
    expect(pre.headers.get('access-control-allow-headers')).toBe('content-type');
    expect(pre.headers.get('access-control-max-age')).toBe('600');
    // preflightContinue: the @Options() route answers; with no @Cors() of its own, the route the
    // preflight asks about decides (none here: POST /api/custom doesn't exist, so the app's).
    const cont = await app({ preflightContinue: true });
    const custom = await preflight(cont, '/api/custom');

    expect(custom.status).toBe(200);
    expect(await custom.text()).toBe('custom options');
    expect(custom.headers.get('access-control-allow-origin')).toBe('*');
  });

  test("refuses origin '*' with credentials at boot", async () => {
    expect(() => cors({ credentials: true })).toThrow(
      "origin '*' can't be combined with credentials",
    );
    expect(() => cors({ credentials: true })).toThrow('List the origins that may send credentials');
    expect(() => cors({ origin: ['*'] })).toThrow("'*' can't be part of an origin list");
    expect(() => cors({ origin: [APP, true as unknown as string] })).toThrow('strings and RegExps');
    expect(() => cors({ optionsSuccessStatus: 404 })).toThrow('2xx');
    expect(() => cors({ maxAge: -1 })).toThrow('maxAge');
    expect(() => Cors({ origin: '*', credentials: true })).toThrow('credentials');
  });
});

describe('CORS on a real server', () => {
  const base = mkdtempSync(join(tmpdir(), 'bunavel-cors-'));

  afterAll(() => rmSync(base, { recursive: true, force: true }));
  const pub = join(base, 'public');

  mkdirSync(pub);
  writeFileSync(join(pub, 'font.txt'), 'font');

  async function live(options: CorsOptions) {
    const a = await app(options, (x) => {
      x.useStaticAssets(pub, { prefix: '/static' });
      x.mount('/auth', () => new Response('mounted'));
    });
    const server = await listenLocal(a);
    const at = (path: string, init?: RequestInit) => fetch(new URL(path, server.url), init);

    return { a, at };
  }

  test('a fixed origin: native static files carry the headers, preflights work on mounts and files', async () => {
    const { a, at } = await live({ origin: APP, credentials: true });

    try {
      let res: Response | undefined;

      expect(await jsCalls(async () => void (res = await at('/static/font.txt')))).toBe(0);
      expect(res!.headers.get('access-control-allow-origin')).toBe(APP);
      expect(res!.headers.get('access-control-allow-credentials')).toBe('true');
      const pre = await at('/static/font.txt', {
        method: 'OPTIONS',
        headers: { origin: APP, 'access-control-request-method': 'GET' },
      });

      expect(pre.status).toBe(204);
      expect(pre.headers.get('access-control-allow-origin')).toBe(APP);
      const mount = await at('/auth/sign-in', {
        method: 'OPTIONS',
        headers: { origin: APP, 'access-control-request-method': 'POST' },
      });

      expect(mount.status).toBe(204);
      expect(mount.headers.get('access-control-allow-origin')).toBe(APP);
      const mounted = await at('/auth/x', { headers: { origin: APP } });

      expect(await mounted.text()).toBe('mounted');
      expect(mounted.headers.get('access-control-allow-origin')).toBe(APP);
    } finally {
      await a.close();
    }
  });

  test('a per-request origin keeps static files in JavaScript, with Vary: Origin', async () => {
    const { a, at } = await live({ origin: [APP] });

    try {
      let res: Response | undefined;

      expect(
        await jsCalls(
          async () => void (res = await at('/static/font.txt', { headers: { origin: APP } })),
        ),
      ).toBeGreaterThan(0);
      expect(res!.headers.get('access-control-allow-origin')).toBe(APP);
      expect(res!.headers.get('vary')).toBe('Origin');
    } finally {
      await a.close();
    }
  });
});
