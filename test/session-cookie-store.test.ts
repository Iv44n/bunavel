import { afterEach, describe, expect, test } from 'bun:test';
import { Bunavel, Controller, Get, Module, Post, type Application, type Ctx } from 'bunavel';
import { cookieStore, SessionModule, session, type SessionModuleOptions } from 'bunavel/session';
import { Browser, SECRET_A, SECRET_B } from './fixtures/session-app';

const apps: Application[] = [];

afterEach(async () => {
  while (apps.length) await apps.pop()!.close();
});

@Controller('/c')
class CookiePages {
  @Get('/get')
  async get(ctx: Ctx<'/get'>) {
    return session(ctx).all();
  }
  @Post('/set')
  async set(ctx: Ctx<'/set'>) {
    await session<Record<string, unknown>>(ctx).assign((await ctx.readBody()) as object);

    return 'ok';
  }
  @Post('/regenerate')
  async regenerate(ctx: Ctx<'/regenerate'>) {
    await session(ctx).regenerate();

    return 'ok';
  }
  @Post('/destroy')
  async destroy(ctx: Ctx<'/destroy'>) {
    await session(ctx).destroy();

    return 'ok';
  }
}

async function cookieApp(options: Partial<SessionModuleOptions> = {}) {
  @Module({
    imports: [
      SessionModule.forRoot({
        ...(options.secrets ? {} : { secret: SECRET_A }),
        store: cookieStore({ maxSize: 600 }),
        ...options,
      }),
    ],
    controllers: [CookiePages],
  })
  class M {}
  const app = await Bunavel.create(M);

  apps.push(app);

  return { app, browser: new Browser(app) };
}

const post = (b: Browser, path: string, body: unknown = {}) =>
  b.fetch(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

describe('the cookie store (AES-GCM)', () => {
  test('the session lives in the cookie, encrypted', async () => {
    const { browser } = await cookieApp();

    await post(browser, '/c/set', { secret: 'launch-codes' });
    const value = browser.jar.get('sid')!;

    expect(value).not.toContain('launch-codes');
    expect(await browser.json('/c/get')).toEqual({ secret: 'launch-codes' });
  });

  test('tampering with the ciphertext or swapping ids gives a new session', async () => {
    const { browser, app } = await cookieApp();

    await post(browser, '/c/set', { role: 'user' });
    const good = browser.jar.get('sid')!;
    const [id, sealed, sig] = good.split('.');
    const flipped = `${sealed!.slice(0, 20)}${sealed![20] === 'A' ? 'B' : 'A'}${sealed!.slice(21)}`;

    browser.jar.set('sid', `${id}.${flipped}.${sig}`);
    expect(await browser.json('/c/get')).toEqual({});
    // Another session's ciphertext under this id fails too (the id is the AES-GCM AAD).
    const other = new Browser(app);

    await post(other, '/c/set', { role: 'admin' });
    const [, otherSealed] = other.jar.get('sid')!.split('.');

    browser.jar.set('sid', `${id}.${otherSealed}.${sig}`);
    expect(await browser.json('/c/get')).toEqual({});
  });

  test('secret rotation decrypts with the old key and re-encrypts with the new one', async () => {
    const before = await cookieApp({ secret: SECRET_A });

    await post(before.browser, '/c/set', { user: 'ada' });
    const after = await cookieApp({ secrets: [SECRET_B, SECRET_A], rolling: true });

    after.browser.jar.set('sid', before.browser.jar.get('sid')!);
    expect(await after.browser.json('/c/get')).toEqual({ user: 'ada' });
    const only = await cookieApp({ secret: SECRET_B });

    only.browser.jar.set('sid', after.browser.jar.get('sid')!);
    expect(await only.browser.json('/c/get')).toEqual({ user: 'ada' });
  });

  test('a session too big for the cookie fails loudly', async () => {
    const { app, browser } = await cookieApp();
    let error: unknown;

    app.onUnhandledError = (e) => (error = e);
    const res = await post(browser, '/c/set', { blob: 'x'.repeat(1000) });

    expect(res.status).toBe(500);
    expect(String(error)).toContain("over the cookie store's maxSize");
  });

  test('expiry is checked from the record, not just the cookie', async () => {
    const { browser } = await cookieApp({ ttl: 40, cookie: { maxAge: 3600 } });

    await post(browser, '/c/set', { user: 'ada' });
    await Bun.sleep(60);
    expect(await browser.json('/c/get')).toEqual({});
  });

  test('regenerate and destroy', async () => {
    const { browser } = await cookieApp();

    await post(browser, '/c/set', { user: 'ada' });
    const before = browser.jar.get('sid')!.split('.')[0];

    await post(browser, '/c/regenerate');
    expect(browser.jar.get('sid')!.split('.')[0]).not.toBe(before);
    expect(await browser.json('/c/get')).toEqual({ user: 'ada' });
    await post(browser, '/c/destroy');
    expect(browser.jar.has('sid')).toBe(false);
  });
});
