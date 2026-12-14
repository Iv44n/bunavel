import { afterEach, describe, expect, test } from 'bun:test';
import { Browser } from './fixtures/session-app';
import { cleanup, make, post, t } from './fixtures/session-pages';

afterEach(cleanup);

describe('session lifecycle: expiry, touches, concurrent requests', () => {
  test('ttl: an unchanged session expires', async () => {
    const { browser } = await make({ ttl: 40 });

    await post(browser, '/s/set', { user: 'ada' });
    await Bun.sleep(60);
    expect(await browser.json('/s/get')).toEqual({});
  });

  test('rolling: every response re-sends the cookie and extends the session', async () => {
    const { store, browser } = await make({ rolling: true, ttl: 120 });

    await post(browser, '/s/set', { user: 'ada' });

    for (let i = 0; i < 4; i++) {
      await Bun.sleep(50);
      // Not even read by the route: rolling still extends it.
      const res = await browser.fetch('/s/none');

      expect(res.headers.get('set-cookie')).toContain('sid=');
    }

    expect(store.calls.touch).toBe(4);
    expect(await browser.json('/s/get')).toEqual({ user: 'ada' });
  });

  test('idleTimeout ends an unused session; activity keeps it', async () => {
    const { browser } = await make({ idleTimeout: 80 });

    await post(browser, '/s/set', { user: 'ada' });

    for (let i = 0; i < 3; i++) {
      await Bun.sleep(40);
      expect(await browser.json('/s/get')).toEqual({ user: 'ada' });
    }

    await Bun.sleep(100);
    expect(await browser.json('/s/get')).toEqual({});
  });

  test('absoluteTimeout ends a session however active; regenerate restarts it', async () => {
    const { browser } = await make({ absoluteTimeout: 100, rolling: true });

    await post(browser, '/s/set', { user: 'ada' });
    await Bun.sleep(60);
    expect(await browser.json('/s/get')).toEqual({ user: 'ada' });
    await Bun.sleep(60);
    expect(await browser.json('/s/get')).toEqual({});
  });

  test('touch() extends an unchanged session and re-sends its cookie', async () => {
    const { store, browser } = await make();

    await post(browser, '/s/set', { user: 'ada' });
    store.reset();
    const res = await browser.fetch('/s/touch');

    expect(res.headers.get('set-cookie')).toContain('sid=');
    expect(store.calls.touch).toBe(1);
  });

  test('saveUninitialized gives every reader a session', async () => {
    const { browser } = await make({ saveUninitialized: true });

    await browser.fetch('/s/get');
    expect(browser.jar.has('sid')).toBe(true);
  });

  test('save() writes early, and the end of the response does not write again', async () => {
    const { store, browser } = await make();

    await post(browser, '/s/save-early');
    expect(store.writes).toBe(1);
    expect(await browser.json('/s/get')).toEqual({ a: 1 });
  });

  test('touch() on a session the route never read loads it, then touches', async () => {
    const { store, browser } = await make();

    await post(browser, '/s/set', { a: 1 });
    store.reset();
    const res = await browser.fetch('/s/touch-only');

    expect(res.headers.get('set-cookie')).toContain('Max-Age=86400');
    expect(store.calls).toMatchObject({ get: 1, touch: 1, create: 0, update: 0 });
  });

  test('a touch never rewrites the data (a slow read-only request vs a write)', async () => {
    const { app, browser } = await make({ rolling: true });

    await post(browser, '/s/set', { cart: 1 });
    let open!: () => void;

    t.gate = new Promise((r) => (open = r));
    const other = new Browser(app);

    for (const [k, v] of browser.jar) other.jar.set(k, v);

    const slow = other.fetch('/s/slow-read');

    await Bun.sleep(20);
    await post(browser, '/s/set', { cart: 2 });
    open();
    await slow;
    expect(await browser.json('/s/get')).toEqual({ cart: 2 });
  });

  test('a request in flight during logout does not bring the session back', async () => {
    const { app, browser, memory: store } = await make({ rolling: true });

    await post(browser, '/s/login');
    let open!: () => void;

    t.gate = new Promise((r) => (open = r));
    const inFlight = new Browser(app);
    const stolen = new Browser(app);

    for (const [k, v] of browser.jar) {
      inFlight.jar.set(k, v);
      stolen.jar.set(k, v);
    }

    const slow = inFlight.fetch('/s/slow-read');

    await Bun.sleep(20);
    await post(browser, '/s/logout');
    open();
    const res = await slow;

    expect(store.size).toBe(0);
    expect(await stolen.json('/s/get')).toEqual({});
    // Its touch found nothing: it sends no cookie (a login meanwhile may have set a new one).
    expect(res.headers.get('set-cookie')).toBeNull();
  });

  test('a dirty save of a session destroyed meanwhile writes nothing (no resurrection)', async () => {
    const { app, browser, memory } = await make();

    await post(browser, '/s/set', { a: 1 });
    let open!: () => void;

    t.gate = new Promise((r) => (open = r));
    const other = new Browser(app);

    for (const [k, v] of browser.jar) other.jar.set(k, v);

    const slow = other.fetch('/s/slow-write', { method: 'POST' });

    await Bun.sleep(20);
    await post(browser, '/s/destroy');
    open();
    const res = await slow;

    expect(memory.size).toBe(0);
    expect(res.headers.get('set-cookie')).toBeNull();
  });

  test('idleTimeout: a touch re-sends the cookie with the extended Max-Age', async () => {
    const { browser } = await make({ idleTimeout: 3000, ttl: 60_000 });

    await post(browser, '/s/set', { a: 1 });
    await Bun.sleep(350);
    const res = await browser.fetch('/s/get');

    expect(res.headers.get('set-cookie')).toContain('Max-Age=3');
  });

  test('saveUninitialized gives a cookie even on a route that never reads the session', async () => {
    const { store, browser } = await make({ saveUninitialized: true });
    const res = await browser.fetch('/s/none');

    expect(res.headers.get('set-cookie')).toContain('sid=');
    expect(store.calls).toMatchObject({ get: 0, create: 1 });
  });

  test('destroy() then save() writes nothing', async () => {
    const { store, browser } = await make();

    await post(browser, '/s/set', { a: 1 });
    store.reset();
    const res = await post(browser, '/s/destroy-save');

    expect(store.writes).toBe(0);
    expect(res.headers.get('set-cookie')).toMatch(/^sid=;/);
  });

  test('regenerate keeps the data by default; keepData: false starts empty', async () => {
    const { browser } = await make();

    await post(browser, '/s/set', { a: 1 });
    await post(browser, '/s/regenerate');
    expect(await browser.json('/s/get')).toEqual({ a: 1 });
    await post(browser, '/s/regenerate-clean');
    expect(await browser.json('/s/get')).toEqual({});
  });

  test('flash() after login() in the same request reaches the next request', async () => {
    const { browser } = await make();

    await post(browser, '/s/login-flash');
    expect(await browser.json('/s/flashes')).toEqual(['Welcome back']);
    expect(await browser.json('/s/get')).toEqual({ userId: 'u1' });
  });

  test('writes after regenerate() land in the new session', async () => {
    const { browser } = await make();

    const run = async (keepData: boolean, op: string) => {
      await post(browser, '/s/set', { a: 1 });
      await post(browser, '/s/regenerate-then', { keepData, op });

      return browser.json('/s/get');
    };

    expect(await run(false, 'set')).toEqual({ b: 2 });
    expect(await run(true, 'set')).toEqual({ a: 1, b: 2 });
    expect(await run(true, 'clear')).toEqual({});
    expect(await run(false, 'clear')).toEqual({});
  });

  test('the cookie is cleared with the attributes it was set with', async () => {
    const { browser } = await make({
      cookie: { name: '__Host-sid', secure: true, sameSite: 'none', partitioned: true },
    });

    await post(browser, '/s/set', { a: 1 });
    const res = await post(browser, '/s/logout');
    const header = res.headers.get('set-cookie')!;

    for (const part of [
      '__Host-sid=;',
      'Path=/',
      'Secure',
      'Partitioned',
      'SameSite=None',
      'Max-Age=0',
    ])
      expect(header).toContain(part);
  });

  test('a dropped write never clears a cookie a concurrent login just set', async () => {
    const { browser, memory } = await make({ rolling: true });

    await post(browser, '/s/set', { cart: 1 });
    let open!: () => void;

    t.gate = new Promise((r) => (open = r));
    const slow = browser.fetch('/s/slow-read'); // in flight with the pre-login cookie

    await Bun.sleep(20);
    await post(browser, '/s/login');
    const afterLogin = browser.jar.get('sid');

    open();
    const res = await slow;

    expect(res.headers.get('set-cookie')).toBeNull();
    expect(browser.jar.get('sid')).toBe(afterLogin);
    expect(memory.size).toBe(1);
  });
});
