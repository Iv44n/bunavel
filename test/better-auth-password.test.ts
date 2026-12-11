import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import { hashPassword as scryptHash } from 'better-auth/crypto';
import { Bunavel, Controller, Get, Module, type Ctx } from 'bunavel';
import { AuthGuard, hashPassword, verifyPassword } from 'bunavel/auth';
import { BetterAuthModule, bunPassword } from 'bunavel/auth/better-auth';
import { createPasswordAuth } from './fixtures/better-auth';

type Auth = Awaited<ReturnType<typeof createPasswordAuth>>;

function storedHash(db: Database, userId: string): string {
  const row = db
    .query<{ password: string }, [string]>(
      "SELECT password FROM account WHERE providerId = 'credential' AND userId = ?",
    )
    .get(userId);

  if (!row) throw new Error('no credential account');

  return row.password;
}

async function signUp(auth: Auth, email: string, password: string) {
  return auth.api.signUpEmail({ body: { email, password, name: email.split('@')[0]! } });
}

async function canSignIn(auth: Auth, email: string, password: string): Promise<boolean> {
  try {
    const result = await auth.api.signInEmail({ body: { email, password } });

    return typeof result.token === 'string';
  } catch (error) {
    if (error instanceof Error && 'statusCode' in error && error.statusCode === 401) return false;

    throw error;
  }
}

async function sessionCookie(auth: Auth, email: string, password: string): Promise<Headers> {
  const { headers } = await auth.api.signInEmail({
    body: { email, password },
    returnHeaders: true,
  });
  const cookie = headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ');

  return new Headers({ cookie });
}

describe('bunPassword() (Better Auth password hook)', () => {
  test('hash and verify have the shape Better Auth expects', async () => {
    const hooks = bunPassword();
    const hash = await hooks.hash('password123');

    expect(hash).toStartWith('$argon2id$v=19$m=65536,t=2,p=1$');
    expect(await hooks.verify({ hash, password: 'password123' })).toBe(true);
    expect(await hooks.verify({ hash, password: 'password124' })).toBe(false);
    expect(await hooks.verify({ hash: '', password: 'password123' })).toBe(false);
    expect(await hooks.verify({ hash, password: '' })).toBe(false);
  });

  test("falls back to Better Auth's own verifier for its scrypt hashes", async () => {
    const legacy = await scryptHash('password123');

    expect(legacy).toMatch(/^[0-9a-f]{32}:[0-9a-f]{128}$/);
    const hooks = bunPassword();

    expect(await hooks.verify({ hash: legacy, password: 'password123' })).toBe(true);
    expect(await hooks.verify({ hash: legacy, password: 'password124' })).toBe(false);
  });

  test('bcrypt option, and existing bcrypt hashes from another system verify', async () => {
    const hooks = bunPassword({ algorithm: 'bcrypt', cost: 4 });
    const hash = await hooks.hash('password123');

    expect(hash).toStartWith('$2b$04$');
    expect(await hooks.verify({ hash, password: 'password123' })).toBe(true);
    // A PHP-style $2y$ hash, e.g. imported from a Laravel app.
    expect(
      await hooks.verify({ hash: hash.replace('$2b$', '$2y$'), password: 'password123' }),
    ).toBe(true);
  });

  test('a custom fallback replaces scrypt, and never sees argon2/bcrypt hashes', async () => {
    const seen: string[] = [];
    const hooks = bunPassword({
      memoryCost: 8,
      timeCost: 1,
      fallback: (password, hash) => {
        seen.push(hash);

        return hash === `md5-ish:${password}`;
      },
    });

    expect(await hooks.verify({ hash: 'md5-ish:pw', password: 'pw' })).toBe(true);
    expect(await hooks.verify({ hash: 'md5-ish:pw', password: 'px' })).toBe(false);
    await hooks.verify({ hash: await hooks.hash('pw'), password: 'pw' });
    expect(seen).toEqual(['md5-ish:pw', 'md5-ish:pw']);
  });

  test('NFKC-normalizes like Better Auth, so composed and decomposed input match', async () => {
    const hooks = bunPassword({ memoryCost: 8, timeCost: 1 });
    const hash = await hooks.hash('café-password');

    expect(await hooks.verify({ hash, password: 'café-password' })).toBe(true);
    // The stored hash is of the normalized form, so plain verifyPassword agrees on NFC input.
    expect(await verifyPassword('café-password', hash)).toBe(true);
    // And the scrypt fallback still normalizes (Better Auth does it itself).
    const legacy = await scryptHash('café-password');

    expect(await hooks.verify({ hash: legacy, password: 'café-password' })).toBe(true);
  });

  test('invalid hashing options fail at configuration time', () => {
    expect(() => bunPassword({ algorithm: 'bcrypt', cost: 2 })).toThrow(RangeError);
  });
});

describe('bunPassword() review fixes', () => {
  test('hashes of raw (non-NFKC) input still verify: imported or made with hashPassword', async () => {
    const hooks = bunPassword({ memoryCost: 8, timeCost: 1 });

    for (const password of ['ｐａｓｓｗｏｒｄ１２３', 'ﬁsh-password']) {
      expect(password.normalize('NFKC')).not.toBe(password);
      const argon = await hashPassword(password, { memoryCost: 8, timeCost: 1 });
      const bcrypt = await hashPassword(password, { algorithm: 'bcrypt', cost: 4 });

      expect(await hooks.verify({ hash: argon, password })).toBe(true);
      expect(await hooks.verify({ hash: bcrypt, password })).toBe(true);
      expect(await hooks.verify({ hash: argon, password: password + '!' })).toBe(false);
    }

    // And the hook's own (normalized) hashes accept both forms.
    const own = await hooks.hash('ﬁsh-password');

    expect(await hooks.verify({ hash: own, password: 'ﬁsh-password' })).toBe(true);
    expect(await hooks.verify({ hash: own, password: 'fish-password' })).toBe(true);
  });

  test('a missing hash is false and never reaches the fallback', async () => {
    let calls = 0;
    const hooks = bunPassword({ fallback: () => (calls++, true) });

    // Better Auth types it as string, but a credential-less row can hand over null.
    for (const hash of [null, undefined, ''])
      expect(await hooks.verify({ hash: hash as unknown as string, password: 'pw' })).toBe(false);

    expect(calls).toBe(0);
  });

  test('$2x$ hashes go to the fallback', async () => {
    const seen: string[] = [];
    const hooks = bunPassword({ fallback: (_p, h) => (seen.push(h), false) });

    expect(await hooks.verify({ hash: '$2x$04$abcdefghijklmnopqrstuu', password: 'pw' })).toBe(
      false,
    );
    expect(seen).toEqual(['$2x$04$abcdefghijklmnopqrstuu']);
  });
});

describe('Better Auth with bunPassword() on bun:sqlite', () => {
  test('sign up stores an argon2id hash, and sign in works', async () => {
    const db = new Database(':memory:');
    const auth = await createPasswordAuth(db, bunPassword());
    const { user } = await signUp(auth, 'ada@x.io', 'password123');
    const hash = storedHash(db, user.id);

    expect(hash).toStartWith('$argon2id$v=19$m=65536,t=2,p=1$');
    expect(await verifyPassword('password123', hash)).toBe(true);
    expect(await canSignIn(auth, 'ada@x.io', 'password123')).toBe(true);
    expect(await canSignIn(auth, 'ada@x.io', 'password124')).toBe(false);
  });

  test('users with default scrypt hashes still sign in after switching, and migrate on password change', async () => {
    const db = new Database(':memory:');

    // Before: Better Auth's default hashing.
    const before = await createPasswordAuth(db);
    const { user } = await signUp(before, 'grace@x.io', 'old-password');
    const legacy = storedHash(db, user.id);

    expect(legacy).toMatch(/^[0-9a-f]{32}:[0-9a-f]{128}$/);

    // After: same database, Bun.password hook.
    const after = await createPasswordAuth(db, bunPassword());

    expect(await canSignIn(after, 'grace@x.io', 'old-password')).toBe(true);
    expect(await canSignIn(after, 'grace@x.io', 'wrong-password')).toBe(false);
    expect(storedHash(db, user.id)).toBe(legacy); // a sign-in alone doesn't rewrite it

    // Changing the password (current one verified via the scrypt fallback) stores argon2id.
    await after.api.changePassword({
      headers: await sessionCookie(after, 'grace@x.io', 'old-password'),
      body: { currentPassword: 'old-password', newPassword: 'new-password' },
    });
    expect(storedHash(db, user.id)).toStartWith('$argon2id$');
    expect(await canSignIn(after, 'grace@x.io', 'new-password')).toBe(true);
    expect(await canSignIn(after, 'grace@x.io', 'old-password')).toBe(false);

    // New users on the same database get argon2id straight away.
    const { user: newUser } = await signUp(after, 'linus@x.io', 'password123');

    expect(storedHash(db, newUser.id)).toStartWith('$argon2id$');
  });

  test('end to end through BetterAuthModule: HTTP sign up, sign in, authenticated route', async () => {
    const db = new Database(':memory:');
    const auth = await createPasswordAuth(db, bunPassword());

    @Controller('/me')
    class MeController {
      @Get('/')
      me(ctx: Ctx<'/'>) {
        return { email: ctx.user?.email };
      }
    }
    @Module({ imports: [BetterAuthModule.forRoot({ auth })], controllers: [MeController] })
    class App {}
    const app = await Bunavel.create(App);

    app.useGlobalGuards(AuthGuard);

    const post = (path: string, body: object) =>
      app.handle(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });

    const up = await post('/api/auth/sign-up/email', {
      email: 'ada@x.io',
      password: 'password123',
      name: 'Ada',
    });

    expect(up.status).toBe(200);
    const { user } = (await up.json()) as { user: { id: string } };

    expect(storedHash(db, user.id)).toStartWith('$argon2id$');

    expect(
      (await post('/api/auth/sign-in/email', { email: 'ada@x.io', password: 'nope-nope' })).status,
    ).toBe(401);
    const signIn = await post('/api/auth/sign-in/email', {
      email: 'ada@x.io',
      password: 'password123',
    });

    expect(signIn.status).toBe(200);
    const cookie = signIn.headers
      .getSetCookie()
      .map((c) => c.split(';')[0])
      .join('; ');
    const me = await app.handle('/me', { headers: { cookie } });

    expect(await me.json()).toEqual({ email: 'ada@x.io' });
    await app.close();
  });
});
