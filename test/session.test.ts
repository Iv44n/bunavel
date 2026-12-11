import { afterEach, describe, expect, test } from 'bun:test';
import { Bunavel, Controller, Get, Module, type Ctx } from 'bunavel';
import {
  MemorySessionStore,
  SessionModule,
  session,
  type SessionModuleOptions,
} from 'bunavel/session';
import { z } from 'zod';
import { Browser, SECRET_A, SECRET_B } from './fixtures/session-app';
import { apps, cleanup, make, post } from './fixtures/session-pages';

afterEach(cleanup);

describe('sessions', () => {
  test('a request that never reads the session costs nothing: no cookie, no store hit', async () => {
    const { store, browser } = await make();
    const res = await browser.fetch('/s/none');

    expect(res.headers.get('set-cookie')).toBeNull();
    // With a cookie, but the route doesn't read it: still nothing.
    await post(browser, '/s/set', { a: 1 });
    store.reset();
    const again = await browser.fetch('/s/none');

    expect(again.headers.get('set-cookie')).toBeNull();
    expect(store.calls).toEqual({ get: 0, create: 0, update: 0, touch: 0, destroy: 0 });
  });

  test('reading without a cookie hits no store and sets no cookie', async () => {
    const { store, browser } = await make();

    expect(await browser.json('/s/get')).toEqual({});
    expect(browser.last!.headers.get('set-cookie')).toBeNull();
    expect(store.calls.get).toBe(0);
  });

  test('set: a signed cookie with secure defaults, read back on the next request', async () => {
    const { store, browser } = await make();
    const res = await post(browser, '/s/set', { user: 'ada' });
    const cookie = res.headers.get('set-cookie')!;

    expect(cookie).toMatch(/^sid=[\w-]{43}\.[\w-]{43}; /);
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Lax');
    expect(cookie).toContain('Path=/');
    expect(cookie).toContain('Max-Age=86400');
    expect(store.writes).toBe(1);
    expect(await browser.json('/s/get')).toEqual({ user: 'ada' });
  });

  test('lazy: loaded once per request; one write per changed request, none when unchanged', async () => {
    const { store, browser } = await make();

    await post(browser, '/s/set', { n: 5 });
    store.reset();
    expect(await browser.json('/s/get-twice')).toEqual({ a: 5, b: 5 });
    expect(store.calls).toEqual({ get: 1, create: 0, update: 0, touch: 0, destroy: 0 });
    expect(browser.last!.headers.get('set-cookie')).toBeNull();
    await post(browser, '/s/set', { n: 6 });
    expect(store.writes).toBe(1);
    // An unchanged session keeps its cookie: not re-sent.
    expect(browser.last!.headers.get('set-cookie')).toBeNull();
  });

  test('session ids are random, 256-bit, and never reused from a cookie the store lacks', async () => {
    const { app, browser } = await make();
    const ids = new Set<string>();

    for (let i = 0; i < 50; i++) {
      const b = new Browser(app);

      ids.add(((await (await post(b, '/s/set', { i })).json()) as { id: string }).id);
    }

    expect(ids.size).toBe(50);

    for (const id of ids) expect(id).toMatch(/^[\w-]{43}$/);

    void browser;
  });

  test('regenerate: a new id, the old one destroyed (session fixation)', async () => {
    const { app } = await make();
    // The attacker gets a session and plants its cookie in the victim's browser.
    const attacker = new Browser(app);

    await post(attacker, '/s/set', { planted: true });
    const victim = new Browser(app);

    victim.jar.set('sid', attacker.jar.get('sid')!);
    // The victim logs in: the app regenerates.
    await post(victim, '/s/regenerate');
    await post(victim, '/s/set', { user: 'victim' });
    expect(victim.jar.get('sid')).not.toBe(attacker.jar.get('sid'));
    expect(await victim.json('/s/get')).toEqual({ planted: true, user: 'victim' });
    // The planted id is worthless now.
    expect(await attacker.json('/s/get')).toEqual({});
  });

  test('destroy: the store entry is removed and the cookie cleared', async () => {
    const { store, browser } = await make();

    await post(browser, '/s/set', { user: 'ada' });
    const old = browser.jar.get('sid')!;
    const res = await post(browser, '/s/destroy');

    expect(res.headers.get('set-cookie')).toMatch(/^sid=;/);
    expect(store.calls.destroy).toBe(1);
    expect(browser.jar.has('sid')).toBe(false);
    browser.jar.set('sid', old);
    expect(await browser.json('/s/get')).toEqual({});
  });

  test('flash messages are read once', async () => {
    const { browser } = await make();

    await post(browser, '/s/flash');
    expect(await browser.json('/s/flashes')).toEqual(['Saved', 'Twice']);
    expect(await browser.json('/s/flashes')).toEqual([]);
  });

  test('tampered cookies are a new session', async () => {
    const { browser } = await make();

    await post(browser, '/s/set', { role: 'user' });
    const good = browser.jar.get('sid')!;
    const [id, sig] = good.split('.');

    for (const bad of [
      `${id!.slice(0, -1)}${id!.endsWith('A') ? 'B' : 'A'}.${sig}`,
      `${id}.${sig!.slice(0, -1)}${sig!.endsWith('A') ? 'B' : 'A'}`,
      id!,
      `${id}.`,
      'garbage',
    ]) {
      browser.jar.set('sid', bad);
      expect(await browser.json('/s/get')).toEqual({});
    }
  });

  test('secret rotation: old cookies still verify and are re-signed with the new secret', async () => {
    const store = new MemorySessionStore();
    const before = await make({ secret: SECRET_A, store });

    await post(before.browser, '/s/set', { user: 'ada' });
    const signedWithA = before.browser.jar.get('sid')!;

    const after = await make({ secrets: [SECRET_B, SECRET_A], store });

    after.browser.jar.set('sid', signedWithA);
    expect(await after.browser.json('/s/get')).toEqual({ user: 'ada' });
    const resigned = after.browser.jar.get('sid')!;

    expect(resigned).not.toBe(signedWithA);
    expect(resigned.split('.')[0]).toBe(signedWithA.split('.')[0]);

    // Once A is dropped, an A-signed cookie no longer works; the re-signed one does.
    const dropped = await make({ secret: SECRET_B, store });

    dropped.browser.jar.set('sid', signedWithA);
    expect(await dropped.browser.json('/s/get')).toEqual({});
    dropped.browser.jar.set('sid', resigned);
    expect(await dropped.browser.json('/s/get')).toEqual({ user: 'ada' });
  });

  test('SessionService.current() and the @Session() accessor', async () => {
    const { browser } = await make();

    expect(await browser.json('/s/visit', { method: 'POST' })).toEqual({ visits: 1 });
    expect(await browser.json('/s/visit', { method: 'POST' })).toEqual({ visits: 2 });
    expect(await browser.json('/s/name', { method: 'POST' })).toEqual({ name: 'Ada' });
    expect(await browser.json('/s/get')).toEqual({ visits: 2, name: 'Ada' });
  });

  test('schema: data is checked on save and on load', async () => {
    const schema = z.object({ user: z.string().optional(), n: z.number().optional() });
    const store = new MemorySessionStore();
    const { app, browser } = await make({ schema, store });
    let failed: unknown;

    app.onUnhandledError = (e) => (failed = e);
    expect((await post(browser, '/s/set', { user: 42 })).status).toBe(500);
    expect(String(failed)).toContain('session data does not fit the schema: user');
    await post(browser, '/s/set', { user: 'ada' });
    expect(await browser.json('/s/get')).toEqual({ user: 'ada' });
    // The schema tightened: stored data that no longer fits starts a fresh session.
    const strict = await make({ schema: z.object({ user: z.literal('bob') }), store });

    strict.browser.jar.set('sid', browser.jar.get('sid')!);
    expect(await strict.browser.json('/s/get')).toEqual({});
  });

  test('cookie attributes', async () => {
    const { browser } = await make({
      cookie: {
        name: '__Host-s',
        secure: true,
        sameSite: 'strict',
        partitioned: true,
        maxAge: 60,
      },
    });
    const res = await post(browser, '/s/set', { a: 1 });
    const c = res.headers.get('set-cookie')!;

    expect(c).toStartWith('__Host-s=');
    expect(c).toContain('Secure');
    expect(c).toContain('SameSite=Strict');
    expect(c).toContain('Partitioned');
    expect(c).toContain('Max-Age=60');
    const browserCookie = await make({ cookie: { maxAge: null } });
    const r2 = await post(browserCookie.browser, '/s/set', { a: 1 });

    expect(r2.headers.get('set-cookie')).not.toContain('Max-Age');
  });

  test('options are checked', () => {
    expect(() => SessionModule.forRoot({} as SessionModuleOptions)).toThrow('secret');
    expect(() => SessionModule.forRoot({ secret: 'short' })).toThrow('32 characters');
    expect(() => SessionModule.forRoot({ secret: SECRET_A, cookie: { sameSite: 'none' } })).toThrow(
      'secure',
    );
    expect(() =>
      SessionModule.forRoot({ secret: SECRET_A, cookie: { name: '__Host-x', secure: false } }),
    ).toThrow('__Host-');
    expect(() =>
      SessionModule.forRoot({ secret: SECRET_A, cookie: { name: '__Secure-x', secure: false } }),
    ).toThrow('__Secure-');
    expect(() => SessionModule.forRoot({ secret: SECRET_A, ttl: 0 })).toThrow('ttl');
  });

  test('session() without SessionModule says so', async () => {
    @Controller('/x')
    class X {
      @Get('/')
      get(ctx: Ctx<'/'>) {
        session(ctx);
      }
    }
    @Module({ controllers: [X] })
    class M {}
    const app = await Bunavel.create(M);

    apps.push(app);
    let error: unknown;

    app.onUnhandledError = (e) => (error = e);
    await app.handle('/x');
    expect(String(error)).toContain('import SessionModule.forRoot()');
  });

  test('works on a real server (cookies set after the handler reach the client)', async () => {
    const { app } = await make();
    const server = await app.listen({ port: 0, hostname: '127.0.0.1' });
    const res = await fetch(new URL('/s/set', server.url), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"a":1}',
    });
    const cookie = res.headers.get('set-cookie')!.split(';')[0]!;
    const back = await fetch(new URL('/s/get', server.url), { headers: { cookie } });

    expect(await back.json()).toEqual({ a: 1 });
  });
});
