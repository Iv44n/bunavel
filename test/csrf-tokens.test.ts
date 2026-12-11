import { describe, expect, test } from 'bun:test';
import { csrf, type Application } from 'bunavel';
import { app, post, reason, SECRET } from './fixtures/csrf';
import { listenLocal } from './fixtures/listen';

describe('useCsrf({ token: true }): double-submit tokens', () => {
  const same = { 'sec-fetch-site': 'same-origin' };

  async function tokenAndCookie(a: Application) {
    const res = await a.handle('http://app.test/f/token');
    const { token } = (await res.json()) as { token: string };
    const cookie = res.headers.get('set-cookie')!;

    expect(cookie).toContain('csrf=');
    expect(cookie).toContain('Path=/');
    expect(cookie).toContain('SameSite=Lax');
    expect(cookie).not.toContain('HttpOnly');

    return { token, cookie: cookie.split(';')[0]! };
  }

  test('a token from csrfToken() in the header or form field passes; the cookie alone does not', async () => {
    const a = await app({ token: true, secret: SECRET });
    const { token, cookie } = await tokenAndCookie(a);

    expect(Bun.CSRF.verify(token, { secret: SECRET })).toBe(true);
    const ok = await post(a, '/f/save', { ...same, cookie, 'x-csrf-token': token });

    expect(ok.status).toBe(200);
    const form = await post(
      a,
      '/f/save',
      { ...same, cookie, 'content-type': 'application/x-www-form-urlencoded' },
      `_csrf=${encodeURIComponent(token)}&name=ada`,
    );

    expect(form.status).toBe(200);
    // The handler still reads the body after the check parsed it.
    expect(await form.json()).toEqual({ saved: true, body: { _csrf: token, name: 'ada' } });
    const missing = await post(a, '/f/save', { ...same, cookie });

    expect(await reason(missing)).toBe('token-missing');
    const noCookie = await post(a, '/f/save', { ...same, 'x-csrf-token': token });

    expect(await reason(noCookie)).toBe('token-missing');
  });

  test("without a secret, development uses Bun's per-process default", async () => {
    const saved = process.env.CSRF_SECRET;

    delete process.env.CSRF_SECRET;

    try {
      const a = await app({ token: true });
      const { token, cookie } = await tokenAndCookie(a);

      expect((await post(a, '/f/save', { ...same, cookie, 'x-csrf-token': token })).status).toBe(
        200,
      );
    } finally {
      if (saved !== undefined) process.env.CSRF_SECRET = saved;
    }
  });

  test('pages carrying a token are not compressed (BREACH)', async () => {
    const a = (await app({ token: true, secret: SECRET })).useCompression({ threshold: 0 });
    const form = await a.handle('http://app.test/f/form', {
      headers: { 'accept-encoding': 'gzip' },
    });

    expect(form.headers.get('content-encoding')).toBeNull();
    expect(await form.text()).toContain('name="_csrf"');
  });

  test('a mismatched, forged or expired token is refused', async () => {
    const a = await app({ token: { expiresIn: 1000 }, secret: SECRET });
    const { token, cookie } = await tokenAndCookie(a);
    const other = Bun.CSRF.generate(SECRET);
    const mismatch = await post(a, '/f/save', { ...same, cookie, 'x-csrf-token': other });

    expect(await reason(mismatch)).toBe('token-mismatch');
    const forged = Bun.CSRF.generate('another-secret-of-some-length');
    const bad = await post(a, '/f/save', {
      ...same,
      cookie: `csrf=${forged}`,
      'x-csrf-token': forged,
    });

    expect(await reason(bad)).toBe('token-invalid');
    const old = Bun.CSRF.generate(SECRET, { expiresIn: 1 });

    await Bun.sleep(5);
    const expired = await post(a, '/f/save', {
      ...same,
      cookie: `csrf=${old}`,
      'x-csrf-token': old,
    });

    expect(await reason(expired)).toBe('token-invalid');
    // The origin check still comes first.
    const cross = await post(a, '/f/save', {
      'sec-fetch-site': 'cross-site',
      cookie,
      'x-csrf-token': token,
    });

    expect(await reason(cross)).toBe('cross-origin');
  });

  test('a valid cookie token is reused; sessionId binds tokens to a session', async () => {
    const a = await app({
      secret: SECRET,
      token: { sessionId: (ctx) => ctx.cookies.get('sid') ?? undefined },
    });
    const res = await a.handle('http://app.test/f/token', { headers: { cookie: 'sid=alice' } });
    const { token } = (await res.json()) as { token: string };
    const again = await a.handle('http://app.test/f/token', {
      headers: { cookie: `sid=alice; csrf=${token}` },
    });

    expect(((await again.json()) as { token: string }).token).toBe(token);
    expect(again.headers.get('set-cookie')).toBeNull();
    const alice = await post(a, '/f/save', {
      ...same,
      cookie: `sid=alice; csrf=${token}`,
      'x-csrf-token': token,
    });

    expect(alice.status).toBe(200);
    const bob = await post(a, '/f/save', {
      ...same,
      cookie: `sid=bob; csrf=${token}`,
      'x-csrf-token': token,
    });

    expect(await reason(bob)).toBe('token-invalid');
  });

  test('csrfField() renders the hidden input; csrfToken() without tokens explains itself', async () => {
    const a = await app({ token: { field: 'authenticity' }, secret: SECRET });
    const html = await (await a.handle('http://app.test/f/form')).text();

    expect(html).toMatch(/<input type="hidden" name="authenticity" value="[\w-]+">/);
    const off = await app();

    off.onUnhandledError = () => {};

    const res = await off.handle('http://app.test/f/token');

    expect(res.status).toBe(500);
  });

  test('boot checks: secret in production, __Host- cookies need secure', () => {
    const env = process.env.NODE_ENV;

    process.env.NODE_ENV = 'production';

    try {
      const saved = process.env.CSRF_SECRET;

      delete process.env.CSRF_SECRET;
      expect(() => csrf({ token: true })).toThrow('tokens need a secret in production');

      if (saved !== undefined) process.env.CSRF_SECRET = saved;

      // In production cookies are secure and get the __Host- prefix.
      expect(() => csrf({ token: true, secret: SECRET })).not.toThrow();
    } finally {
      process.env.NODE_ENV = env;
    }

    expect(() => csrf({ token: { cookie: '__Host-x', secure: false }, secret: SECRET })).toThrow(
      'needs secure: true',
    );
    expect(() => csrf({ token: true, secret: 'short' })).toThrow('at least 16');
  });

  test('on a real server: the cookie round-trips through Bun.serve', async () => {
    const a = await app({ token: true, secret: SECRET });
    const server = await listenLocal(a);

    try {
      const res = await fetch(new URL('/f/token', server.url));
      const { token } = (await res.json()) as { token: string };
      const cookie = res.headers.get('set-cookie')!.split(';')[0]!;
      const ok = await fetch(new URL('/f/save', server.url), {
        method: 'POST',
        headers: { cookie, 'x-csrf-token': token, origin: server.url.origin },
      });

      expect(ok.status).toBe(200);
      const cross = await fetch(new URL('/f/save', server.url), {
        method: 'POST',
        headers: { cookie, 'x-csrf-token': token, origin: 'https://evil.test' },
      });

      expect(cross.status).toBe(403);
    } finally {
      await a.close();
    }
  });
});
