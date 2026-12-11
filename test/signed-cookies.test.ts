import { describe, expect, test } from 'bun:test';
import {
  Bunavel,
  Controller,
  Get,
  Module,
  SignedCookies,
  signedCookies,
  type Application,
  type Ctx,
  type SignedCookiesOptions,
} from 'bunavel';
import { listenLocal } from './fixtures/listen';

const KEY_A = 'a'.repeat(32);
const KEY_B = 'b'.repeat(32);

@Controller('/s')
class Session {
  @Get('/login')
  login(ctx: Ctx<'/login'>) {
    signedCookies(ctx).set('sid', 'user-42', { maxAge: 3600 });

    return 'ok';
  }
  @Get('/me')
  me(ctx: Ctx<'/me'>) {
    const jar = signedCookies(ctx);

    return { sid: jar.get('sid'), has: jar.has('sid') };
  }
  @Get('/logout')
  logout(ctx: Ctx<'/logout'>) {
    signedCookies(ctx).delete('sid');

    return 'bye';
  }
}

async function app(options: SignedCookiesOptions | SignedCookies): Promise<Application> {
  @Module({ controllers: [Session] })
  class M {}
  const a = await Bunavel.create(M);

  return a.useSignedCookies(options);
}

const cookieOf = (res: Response) => res.headers.get('set-cookie')!.split(';')[0]!;

describe('signed cookies', () => {
  test('set() signs with secure defaults; get() verifies', async () => {
    const a = await app({ keys: [KEY_A] });
    const res = await a.handle('/s/login');
    const header = res.headers.get('set-cookie')!;

    expect(header).toMatch(/^sid=user-42\.[\w-]{43}; /);
    expect(header).toContain('HttpOnly');
    expect(header).toContain('SameSite=Lax');
    expect(header).toContain('Path=/');
    expect(header).toContain('Max-Age=3600');
    expect(header).not.toContain('Secure');
    const me = await a.handle('/s/me', { headers: { cookie: cookieOf(res) } });

    expect(await me.json()).toEqual({ sid: 'user-42', has: true });
  });

  test('a tampered, unsigned, moved or foreign-key cookie reads as null', async () => {
    const a = await app({ keys: [KEY_A] });
    const signed = cookieOf(await a.handle('/s/login')).slice('sid='.length);
    const read = async (cookie: string) =>
      ((await (await a.handle('/s/me', { headers: { cookie } })).json()) as { sid: string | null })
        .sid;

    expect(await read(`sid=${signed.replace('user-42', 'user-43')}`)).toBeNull();
    expect(await read('sid=user-42')).toBeNull();
    expect(await read(`sid=${signed.slice(0, -1)}`)).toBeNull();
    expect(await read('')).toBeNull();
    // The name is signed too: a value signed for another cookie doesn't verify here.
    const jar = new SignedCookies({ keys: [KEY_A] });

    expect(await read(`sid=${jar.sign('other', 'user-42')}`)).toBeNull();
    expect(
      await read(`sid=${new SignedCookies({ keys: KEY_B }).sign('sid', 'user-42')}`),
    ).toBeNull();
  });

  test('key rotation: the first key signs, every key verifies, old ones are flagged stale', async () => {
    const old = new SignedCookies({ keys: [KEY_A] });
    const rotated = new SignedCookies({ keys: [KEY_B, KEY_A] });
    const fromOld = old.sign('sid', 'v');

    expect(rotated.unsign('sid', fromOld)).toBe('v');
    expect(rotated.read({ cookies: new Bun.CookieMap({ sid: fromOld }) }, 'sid')).toEqual({
      value: 'v',
      stale: true,
    });
    const fresh = rotated.sign('sid', 'v');

    expect(rotated.read({ cookies: new Bun.CookieMap({ sid: fresh }) }, 'sid')!.stale).toBe(false);
    // Dropping the old key retires its cookies.
    expect(new SignedCookies({ keys: [KEY_B] }).unsign('sid', fromOld)).toBeNull();
  });

  test('values with dots and other algorithms round-trip', () => {
    for (const algorithm of ['sha256', 'sha384', 'sha512'] as const) {
      const jar = new SignedCookies({ keys: KEY_A, algorithm });

      expect(jar.unsign('n', jar.sign('n', 'a.b.c'))).toBe('a.b.c');
    }
  });

  test('delete() clears it; production cookies are Secure; defaults can be overridden', async () => {
    const a = await app({ keys: [KEY_A] });
    const del = (await a.handle('/s/logout')).headers.get('set-cookie')!;

    expect(del).toMatch(/^sid=; /);
    expect(del).toContain('Path=/');
    const env = process.env.NODE_ENV;

    process.env.NODE_ENV = 'production';

    try {
      const prod = await app(new SignedCookies({ keys: [KEY_A] }));

      expect((await prod.handle('/s/login')).headers.get('set-cookie')).toContain('Secure');
    } finally {
      process.env.NODE_ENV = env;
    }

    const custom = await app({ keys: [KEY_A], defaults: { sameSite: 'strict', path: '/s' } });
    const header = (await custom.handle('/s/login')).headers.get('set-cookie')!;

    expect(header).toContain('SameSite=Strict');
    expect(header).toContain('Path=/s');
  });

  test('bad keys fail at construction; signedCookies() without the middleware explains itself', async () => {
    expect(() => new SignedCookies({ keys: [] })).toThrow('at least one key');
    expect(() => new SignedCookies({ keys: ['short'] })).toThrow('at least 32 characters');
    expect(() => new SignedCookies({ keys: KEY_A, algorithm: 'md5' as 'sha256' })).toThrow(
      'algorithm',
    );
    @Module({ controllers: [Session] })
    class M {}
    const bare = await Bunavel.create(M);

    bare.onUnhandledError = () => {};

    expect((await bare.handle('/s/me')).status).toBe(500);
  });

  test('on a real server: Bun.serve applies the cookie, and it reads back', async () => {
    const a = await app({ keys: [KEY_A] });
    const server = await listenLocal(a);

    try {
      const login = await fetch(new URL('/s/login', server.url));
      const me = await fetch(new URL('/s/me', server.url), {
        headers: { cookie: cookieOf(login) },
      });

      expect(await me.json()).toEqual({ sid: 'user-42', has: true });
    } finally {
      await a.close();
    }
  });
});
