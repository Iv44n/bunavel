import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { request } from 'bunavel/testing';
import type { TokenPair } from '../src/identity/dto/tokens.dto';
import { BETTER_AUTH } from '../src/identity/identity.constants';
import { RefreshTokensService } from '../src/identity/refresh-tokens.service';
import { PG_URL, bootApp, signUp, type TestApp } from './support/app';

const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
const decode = (part: string) => JSON.parse(Buffer.from(part, 'base64url').toString());

describe.skipIf(!PG_URL)('auth (e2e, TEST_PG_URL)', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await bootApp();
  });

  afterAll(() => t.close());

  const me = (authorization: string) => request(t.app).get('/auth/me').set({ authorization });
  const refresh = (refreshToken: string) =>
    request(t.app).post('/auth/refresh').send({ refreshToken });

  describe('sign-up and sign-in', () => {
    test('sign-up answers a token pair', async () => {
      const tokens = await signUp(t.app, 'ada@example.com');

      expect(tokens).toMatchObject({ tokenType: 'Bearer', expiresIn: 900 });
      expect(tokens.accessToken.split('.')).toHaveLength(3);
      expect(await me(`Bearer ${tokens.accessToken}`).expect(200).json()).toEqual({
        id: expect.any(String),
        email: 'ada@example.com',
        name: 'Ada',
      });
    });

    test('an email can sign up once', async () => {
      const res = await request(t.app)
        .post('/auth/sign-up')
        .send({ email: 'ada@example.com', name: 'Ada', password: 'correct horse battery' })
        .expect(422);

      expect(res.body).toMatchObject({ code: 'USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL' });
    });

    test('bodies are validated', async () => {
      await request(t.app)
        .post('/auth/sign-up')
        .send({ email: 'nope', name: '', password: 'short' })
        .expect(400);
      await request(t.app)
        .post('/auth/sign-in')
        .send({ email: 'ada@example.com', password: 'x'.repeat(129) })
        .expect(400);
    });

    test('sign-in with the right password, 401 with a wrong one', async () => {
      await request(t.app)
        .post('/auth/sign-in')
        .send({ email: 'ada@example.com', password: 'wrong password' })
        .expect(401);

      const tokens = await request(t.app)
        .post('/auth/sign-in')
        .send({ email: 'ada@example.com', password: 'correct horse battery' })
        .expect(200)
        .json<TokenPair>();

      await me(`Bearer ${tokens.accessToken}`).expect(200);
    });

    test("Better Auth's own sessions are not left behind", async () => {
      const [{ count }] = await t.db`select count(*)::int as count from "session"`;

      expect(count).toBe(0);
    });
  });

  describe('access tokens', () => {
    let tokens: TokenPair;
    let claims: Record<string, unknown>;
    let header: { kid: string };

    beforeAll(async () => {
      tokens = await signUp(t.app, 'grace@example.com', 'Grace');

      const [h, p] = tokens.accessToken.split('.');

      header = decode(h!);
      claims = decode(p!);
    });

    /** A token signed by the app's real key, with some claims changed. */
    const signed = async (changes: Record<string, unknown>) => {
      const { token } = await t.app.get(BETTER_AUTH).api.signJWT({
        body: { payload: { ...claims, ...changes } },
      });

      return `Bearer ${token}`;
    };

    test('the scheme is case-insensitive', async () => {
      await me(`bearer ${tokens.accessToken}`).expect(200);
    });

    test('a token signed with the real key and the same claims is accepted', async () => {
      await me(await signed({})).expect(200);
    });

    test('refused: no token, garbage, a refresh token', async () => {
      await request(t.app).get('/auth/me').expect(401);
      await me('Bearer not-a-jwt').expect(401);
      await me(`Bearer ${tokens.refreshToken}`).expect(401);
    });

    test('refused: an expired token, another issuer or audience', async () => {
      await me(await signed({ exp: Math.floor(Date.now() / 1000) - 60 })).expect(401);
      await me(await signed({ iss: 'https://evil.example' })).expect(401);
      await me(await signed({ aud: 'https://another-api.example' })).expect(401);
    });

    test('refused: a changed payload, alg "none", another key under the same kid', async () => {
      const [h, , signature] = tokens.accessToken.split('.');
      const forged = b64({ ...claims, sub: 'someone-else' });
      const none = `${b64({ alg: 'none', kid: header.kid })}.${b64(claims)}.`;
      const { privateKey } = (await crypto.subtle.generateKey('Ed25519', false, [
        'sign',
        'verify',
      ])) as CryptoKeyPair;
      const body = `${b64({ alg: 'EdDSA', kid: header.kid })}.${b64(claims)}`;
      const otherKey = Buffer.from(
        await crypto.subtle.sign('Ed25519', privateKey, new TextEncoder().encode(body)),
      ).toString('base64url');

      await me(`Bearer ${h}.${forged}.${signature}`).expect(401);
      await me(`Bearer ${none}`).expect(401);
      await me(`Bearer ${body}.${otherKey}`).expect(401);
    });

    test('the JWKS lists the key that signed the token', async () => {
      const { keys } = await request(t.app)
        .get('/auth/jwks')
        .expect(200)
        .json<{ keys: { kid: string }[] }>();

      expect(keys.map((key) => key.kid)).toContain(header.kid);
    });
  });

  describe('refresh tokens', () => {
    test('a refresh token is stored only as a hash', async () => {
      const { refreshToken } = await signUp(t.app, 'hash@example.com', 'Hash');
      const rows = await t.db`select token_hash from refresh_tokens`;

      expect(rows.length).toBeGreaterThan(0);
      expect(rows.map((r: { token_hash: string }) => r.token_hash)).not.toContain(refreshToken);
    });

    test('refresh rotates; the new access token keeps the sign-in time', async () => {
      const first = await signUp(t.app, 'linus@example.com', 'Linus');
      const second = await refresh(first.refreshToken).expect(200).json<TokenPair>();
      const claimsOf = (p: TokenPair) => decode(p.accessToken.split('.')[1]!);

      expect(second.refreshToken).not.toBe(first.refreshToken);
      expect(claimsOf(second).auth_time).toBe(claimsOf(first).auth_time);
      expect(claimsOf(second).sid).toBe(claimsOf(first).sid);
      await me(`Bearer ${second.accessToken}`).expect(200);
      await refresh(second.refreshToken).expect(200);
    });

    test('reusing a used refresh token revokes all of the user’s sessions', async () => {
      const stolen = await signUp(t.app, 'reuse@example.com', 'Reuse');
      const laptop = await request(t.app)
        .post('/auth/sign-in')
        .send({ email: 'reuse@example.com', password: 'correct horse battery' })
        .json<TokenPair>();
      const rotated = await refresh(stolen.refreshToken).expect(200).json<TokenPair>();

      await refresh(stolen.refreshToken).expect(401);
      await refresh(rotated.refreshToken).expect(401);
      await refresh(laptop.refreshToken).expect(401);
    });

    test('of two concurrent refreshes with one token, exactly one wins', async () => {
      const { refreshToken } = await signUp(t.app, 'race@example.com', 'Race');
      const results = await Promise.all([refresh(refreshToken), refresh(refreshToken)]);

      expect(results.map((r) => r.status).sort()).toEqual([200, 401]);

      // The loser presented a used token: reuse detection revoked the winner's new one too.
      const winner = results.find((r) => r.status === 200)!.body as TokenPair;

      await refresh(winner.refreshToken).expect(401);
    });

    test('a sign-in lasts SESSION_MAX_AGE at most, however often it is refreshed', async () => {
      const tokens = await signUp(t.app, 'old@example.com', 'Old');
      const sid = decode(tokens.accessToken.split('.')[1]!).sid as string;

      await t.db`update refresh_sessions set expires_at = now() - interval '1 second' where id = ${sid}`;
      await refresh(tokens.refreshToken).expect(401);
    });

    test('an idle refresh token expires', async () => {
      const tokens = await signUp(t.app, 'idle@example.com', 'Idle');

      await t.db`update refresh_tokens set expires_at = now() - interval '1 second'`;
      await refresh(tokens.refreshToken).expect(401);
    });

    test('the hourly cleanup drops ended sessions and expired tokens', async () => {
      const kept = await signUp(t.app, 'kept@example.com', 'Kept');
      const ended = await signUp(t.app, 'ended@example.com', 'Ended');
      const sidOf = (p: TokenPair) => decode(p.accessToken.split('.')[1]!).sid as string;

      await t.db`update refresh_sessions set expires_at = now() where id = ${sidOf(ended)}`;
      await t.app.get(RefreshTokensService).removeExpired();

      const ids = (await t.db`select id from refresh_sessions`).map((r: { id: string }) => r.id);

      expect(ids).toContain(sidOf(kept));
      expect(ids).not.toContain(sidOf(ended));
    });

    test('sign-out revokes the refresh token', async () => {
      const tokens = await signUp(t.app, 'temp@example.com', 'Temp');

      await request(t.app)
        .post('/auth/sign-out')
        .send({ refreshToken: tokens.refreshToken })
        .expect(204);
      await refresh(tokens.refreshToken).expect(401);
    });
  });
});
