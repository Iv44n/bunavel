import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { request } from 'bunavel/testing';
import type { TokenPair } from '../src/identity/dto/tokens.dto';
import { PG_URL, bearer, bootApp, signUp, type TestApp } from './support/app';

interface Account {
  provider: string;
  accountId: string;
}

const password = 'correct horse battery';

describe.skipIf(!PG_URL)('Google sign-in and connected accounts (e2e, TEST_PG_URL)', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await bootApp();
  });

  afterAll(() => t.close());

  const googleSignIn = async (claims: Record<string, unknown>, nonce?: string) =>
    request(t.app)
      .post('/auth/google')
      .send({ idToken: await t.google.idToken(claims), nonce });

  const googleTokens = async (claims: Record<string, unknown>) => {
    const res = await googleSignIn(claims);

    expect(res.status).toBe(200);

    return res.body as TokenPair;
  };

  const signIn = (email: string) =>
    request(t.app).post('/auth/sign-in').send({ email, password }).expect(200).json<TokenPair>();

  const connect = async (tokens: TokenPair, claims: Record<string, unknown>) =>
    request(t.app)
      .post('/me/accounts/google')
      .set(bearer(tokens))
      .send({ idToken: await t.google.idToken(claims) });

  const refresh = (tokens: TokenPair) =>
    request(t.app).post('/auth/refresh').send({ refreshToken: tokens.refreshToken });

  describe('signing in with Google', () => {
    test('the first sign-in creates the user; the next finds them', async () => {
      const claims = { sub: 'g-ada', email: 'ada@gmail.com', name: 'Ada Lovelace' };
      const first = await googleTokens(claims);
      const me = await request(t.app).get('/auth/me').set(bearer(first)).expect(200).json();

      expect(me).toMatchObject({ email: 'ada@gmail.com', name: 'Ada Lovelace' });

      const second = await googleTokens(claims);

      expect(await request(t.app).get('/auth/me').set(bearer(second)).json()).toEqual(me);
      expect(
        await request(t.app).get('/me/accounts').set(bearer(second)).json<Account[]>(),
      ).toMatchObject([{ provider: 'google', accountId: 'g-ada' }]);
      // The tokens work like any others.
      await request(t.app).post('/notes').set(bearer(second)).send({ title: 'Hi' }).expect(201);
      await refresh(second).expect(200);
    });

    test('invalid ID tokens are refused', async () => {
      expect((await googleSignIn({ aud: 'another-client' })).status).toBe(401);
      expect((await googleSignIn({ exp: Math.floor(Date.now() / 1000) - 3600 })).status).toBe(401);
      expect((await googleSignIn({ sub: 'g-x', email_verified: false })).status).toBe(401);
      await request(t.app).post('/auth/google').send({ idToken: 'nope' }).expect(401);
    });

    test('a nonce, when sent, must be in the token', async () => {
      const claims = { sub: 'g-nonce', email: 'nonce@gmail.com', nonce: 'n-1' };

      expect((await googleSignIn(claims, 'n-2')).status).toBe(401);
      expect((await googleSignIn(claims, 'n-1')).status).toBe(200);
    });

    test("Google can't sign in to an account that has the same email", async () => {
      await signUp(t.app, 'grace@example.com', 'Grace');

      const res = await googleSignIn({ sub: 'g-grace', email: 'grace@example.com' });

      expect(res.status).toBe(409);
    });
  });

  describe('connected accounts', () => {
    test('connecting Google signs out the other sessions; then Google signs in', async () => {
      const laptop = await signUp(t.app, 'linus@example.com', 'Linus');
      const phone = await signIn('linus@example.com');
      const res = await connect(phone, { sub: 'g-linus', email: 'linus@gmail.com' });

      expect(res.status).toBe(200);
      expect((res.body as Account[]).map((a) => a.provider).sort()).toEqual([
        'credential',
        'google',
      ]);
      await refresh(laptop).expect(401);
      await refresh(phone).expect(200);

      const viaGoogle = await googleTokens({ sub: 'g-linus', email: 'linus@gmail.com' });

      expect(await request(t.app).get('/auth/me').set(bearer(viaGoogle)).json()).toMatchObject({
        email: 'linus@example.com',
      });
    });

    test('changes need a recent sign-in, not just a refreshed token', async () => {
      const tokens = await signUp(t.app, 'stale@example.com', 'Stale');

      await t.db`update refresh_sessions set authenticated_at = now() - interval '1 hour'`;

      const refreshed = await refresh(tokens).expect(200).json<TokenPair>();

      expect((await connect(refreshed, { sub: 'g-stale', email: 's@gmail.com' })).status).toBe(403);
      await request(t.app).delete('/me/accounts/credential').set(bearer(refreshed)).expect(403);
    });

    test('changes need a sign-in that is still signed in', async () => {
      const tokens = await signUp(t.app, 'gone@example.com', 'Gone');

      await request(t.app)
        .post('/auth/sign-out')
        .send({ refreshToken: tokens.refreshToken })
        .expect(204);
      // The access token is still within its 15 minutes, but its sign-in has ended.
      expect((await connect(tokens, { sub: 'g-gone', email: 'gone@gmail.com' })).status).toBe(401);
    });

    test('two concurrent disconnects leave one method', async () => {
      const both = await signUp(t.app, 'both@example.com', 'Both');

      expect((await connect(both, { sub: 'g-both', email: 'both@gmail.com' })).status).toBe(200);

      const results = await Promise.all([
        request(t.app).delete('/me/accounts/google').set(bearer(both)),
        request(t.app).delete('/me/accounts/credential').set(bearer(both)),
      ]);

      expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
      expect(await request(t.app).get('/me/accounts').set(bearer(both)).json()).toHaveLength(1);
    });

    test('one Google account per user, and one user per Google account', async () => {
      const owner = await signUp(t.app, 'owner@example.com', 'Owner');

      expect((await connect(owner, { sub: 'g-owner', email: 'o@gmail.com' })).status).toBe(200);
      expect((await connect(owner, { sub: 'g-second', email: 'o2@gmail.com' })).status).toBe(409);

      const other = await signUp(t.app, 'other@example.com', 'Other');

      expect((await connect(other, { sub: 'g-owner', email: 'o@gmail.com' })).status).toBe(409);
    });

    test('disconnecting keeps at least one way to sign in', async () => {
      const onlyGoogle = await googleTokens({ sub: 'g-only', email: 'only@gmail.com' });

      await request(t.app).delete('/me/accounts/google').set(bearer(onlyGoogle)).expect(409);
      await request(t.app).delete('/me/accounts/credential').set(bearer(onlyGoogle)).expect(404);

      const mixed = await signUp(t.app, 'mixed@example.com', 'Mixed');

      expect((await connect(mixed, { sub: 'g-mixed', email: 'mixed@gmail.com' })).status).toBe(200);

      const left = await request(t.app)
        .delete('/me/accounts/google')
        .set(bearer(mixed))
        .expect(200)
        .json<Account[]>();

      expect(left.map((a) => a.provider)).toEqual(['credential']);
    });

    test('connected accounts need an access token', async () => {
      await request(t.app).get('/me/accounts').expect(401);
    });
  });
});
