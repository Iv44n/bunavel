import { describe, expect, test } from 'bun:test';
import { Bunavel, csrf, Module } from 'bunavel';
import { app, Forms, post, reason } from './fixtures/csrf';

describe('useCsrf(): origin checks (the default)', () => {
  test('same-origin and non-browser requests pass; cross-site ones get a 403 saying why', async () => {
    const a = await app();

    expect((await post(a, '/f/save', { 'sec-fetch-site': 'same-origin' })).status).toBe(200);
    expect((await post(a, '/f/save', { 'sec-fetch-site': 'none' })).status).toBe(200);
    expect((await post(a, '/f/save')).status).toBe(200); // curl: no Origin, no Sec-Fetch-Site
    expect((await post(a, '/f/save', { origin: 'http://app.test' })).status).toBe(200);
    const cross = await post(a, '/f/save', {
      'sec-fetch-site': 'cross-site',
      origin: 'https://evil.test',
    });

    expect(cross.status).toBe(403);
    expect(await cross.json()).toEqual({
      statusCode: 403,
      message: 'CSRF check failed: cross-origin request',
      reason: 'cross-origin',
    });
    // Older browsers: Origin only.
    expect((await post(a, '/f/save', { origin: 'https://evil.test' })).status).toBe(403);
    expect(await reason(await post(a, '/f/save', { origin: 'null' }))).toBe('null-origin');
    const sameSite = await post(a, '/f/save', { 'sec-fetch-site': 'same-site' });

    expect(await reason(sameSite)).toBe('same-site');

    // Safe methods are never checked.
    for (const method of ['GET', 'HEAD', 'OPTIONS']) {
      const safe = await a.handle('http://app.test/missing', {
        method,
        headers: { 'sec-fetch-site': 'cross-site', origin: 'https://evil.test' },
      });

      expect(safe.status).toBe(404);
    }
  });

  test('trustedOrigins, allowSameSite, exclude and @SkipCsrf()', async () => {
    const a = await app({
      trustedOrigins: ['https://admin.app.test/'],
      allowSameSite: true,
      exclude: ['/f/save/*', /^\/hooks\//],
    });
    const trusted = await post(a, '/f/save', {
      'sec-fetch-site': 'cross-site',
      origin: 'https://admin.app.test',
    });

    expect(trusted.status).toBe(200);
    expect((await post(a, '/f/save', { 'sec-fetch-site': 'same-site' })).status).toBe(200);
    const evil = { 'sec-fetch-site': 'cross-site', origin: 'https://evil.test' };

    expect((await post(a, '/f/webhook', evil)).status).toBe(200);
    expect((await post(a, '/open', evil)).status).toBe(200);
    expect((await post(a, '/open/checked', evil)).status).toBe(403);
    const b = await app({ exclude: ['/f/*'] });

    expect((await post(b, '/f/save', evil)).status).toBe(200);
    expect(() => csrf({ trustedOrigins: ['not a url'] })).toThrow("isn't an origin");
    expect(() => csrf({ exclude: ['f/x'] })).toThrow("must start with '/'");
  });

  test('also guards 404s and mounts', async () => {
    @Module({})
    class M {}
    const a = await Bunavel.create(M);

    a.mount('/auth', () => new Response('mounted'));
    a.useCsrf();
    const evil = { 'sec-fetch-site': 'cross-site', origin: 'https://evil.test' };

    expect((await post(a, '/auth/sign-in', evil)).status).toBe(403);
    expect((await post(a, '/auth/sign-in', { 'sec-fetch-site': 'same-origin' })).status).toBe(200);
    expect((await post(a, '/missing', evil)).status).toBe(403);
  });
});

describe('a CSRF 403 carries the CORS and security headers', () => {
  for (const order of ['csrf first', 'csrf last']) {
    test(`registered ${order}`, async () => {
      @Module({ controllers: [Forms] })
      class M {}
      const a = await Bunavel.create(M);

      if (order === 'csrf first') a.useCsrf();

      a.useSecurityHeaders();
      a.enableCors({ origin: 'https://spa.test', credentials: true });

      if (order === 'csrf last') a.useCsrf();

      const res = await post(a, '/f/save', {
        origin: 'https://evil.test',
        'sec-fetch-site': 'cross-site',
      });

      expect(res.status).toBe(403);
      expect(await reason(res)).toBe('cross-origin');
      expect(res.headers.get('access-control-allow-origin')).toBe('https://spa.test');
      expect(res.headers.get('access-control-allow-credentials')).toBe('true');
      expect(res.headers.get('x-content-type-options')).toBe('nosniff');
      expect(res.headers.has('content-security-policy')).toBe(true);
    });
  }
});
