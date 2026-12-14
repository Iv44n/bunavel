import { afterAll, afterEach, beforeAll, describe, expect, setSystemTime, test } from 'bun:test';
import { Test } from 'bunavel/testing';
import { AppConfig } from '../src/config/app.config';
import { GoogleIdTokenVerifier } from '../src/identity/google/google-id-token.verifier';
import { CLIENT_ID, startFakeGoogle, type FakeGoogle } from './support/fake-google';

// No database and no network: each test gets a fresh verifier (an empty key cache) that checks
// tokens against a local fake of Google's key server.
const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
const now = () => Math.floor(Date.now() / 1000);

describe('GoogleIdTokenVerifier', () => {
  let google: FakeGoogle;

  beforeAll(async () => {
    google = await startFakeGoogle();
  });

  afterAll(() => google.stop());
  afterEach(() => setSystemTime());

  async function verifier(jwksUrl = google.jwksUrl) {
    const app = await Test.createTestingModule({
      providers: [
        GoogleIdTokenVerifier,
        { provide: AppConfig, useValue: { GOOGLE_CLIENT_ID: CLIENT_ID, GOOGLE_JWKS_URL: jwksUrl } },
      ],
    }).compile();

    return app.get(GoogleIdTokenVerifier);
  }

  test('accepts a token Google signed for this client, under either issuer spelling', async () => {
    const v = await verifier();

    expect(await v.verify(await google.idToken())).toMatchObject({ sub: '1000001' });
    expect(await v.verify(await google.idToken({ iss: 'accounts.google.com' }))).not.toBeNull();
    expect(await v.verify(await google.idToken({ nonce: 'n-1' }), 'n-1')).not.toBeNull();
  });

  test.each([
    ['another audience', { aud: 'someone-else' }],
    ['another issuer', { iss: 'https://evil.example' }],
    ['an expired token', { exp: now() - 3600 }],
    ['a token issued in the future', { iat: now() + 3600 }],
    ['a token not valid yet', { nbf: now() + 3600 }],
    ['an unverified email', { email_verified: false }],
    ['no email_verified claim', { email_verified: undefined }],
  ])('refuses %s', async (_, claims) => {
    expect(await (await verifier()).verify(await google.idToken(claims))).toBeNull();
  });

  test('refuses a wrong or missing nonce when one is expected', async () => {
    const v = await verifier();

    expect(await v.verify(await google.idToken({ nonce: 'a' }), 'b')).toBeNull();
    expect(await v.verify(await google.idToken(), 'b')).toBeNull();
  });

  test('refuses a tampered payload, another algorithm, alg "none" and garbage', async () => {
    const v = await verifier();
    const [header, payload, signature] = (await google.idToken()).split('.');
    const { kid } = JSON.parse(Buffer.from(header!, 'base64url').toString());
    const forged = b64({ sub: 'evil', aud: CLIENT_ID });

    expect(await v.verify(`${header}.${forged}.${signature}`)).toBeNull();
    expect(await v.verify(`${b64({ alg: 'HS256', kid })}.${payload}.${signature}`)).toBeNull();
    expect(await v.verify(`${b64({ alg: 'none', kid })}.${payload}.`)).toBeNull();
    expect(await v.verify('not.a.jwt')).toBeNull();
    expect(await v.verify('')).toBeNull();
  });

  test("refuses a token signed by another key under Google's kid", async () => {
    const impostor = await startFakeGoogle();
    const [header] = (await google.idToken()).split('.');
    const { kid } = JSON.parse(Buffer.from(header!, 'base64url').toString());

    try {
      expect(await (await verifier()).verify(await impostor.idToken({}, { kid }))).toBeNull();
    } finally {
      await impostor.stop();
    }
  });

  test('fetches the key set once, even for concurrent and made-up kids', async () => {
    const v = await verifier();
    const before = google.jwksRequests();
    const token = await google.idToken();

    await Promise.all([v.verify(token), v.verify(token), v.verify(token)]);
    await v.verify(await google.idToken({}, { kid: 'made-up' }));
    expect(google.jwksRequests() - before).toBe(1);
  });

  test("follows Google's rotation, at most once per 30 seconds", async () => {
    const rotating = await startFakeGoogle();
    const v = await verifier(rotating.jwksUrl);

    try {
      expect(await v.verify(await rotating.idToken())).not.toBeNull();
      await rotating.rotate();

      // Too soon after the last fetch: the new kid is unknown for now.
      expect(await v.verify(await rotating.idToken())).toBeNull();
      setSystemTime(new Date(Date.now() + 31_000));
      expect(await v.verify(await rotating.idToken())).not.toBeNull();
      expect(rotating.jwksRequests()).toBe(2);
    } finally {
      await rotating.stop();
    }
  });

  test('refetches when max-age runs out; keeps unexpired keys while Google is down', async () => {
    const flaky = await startFakeGoogle();
    const v = await verifier(flaky.jwksUrl);

    try {
      expect(await v.verify(await flaky.idToken())).not.toBeNull();
      flaky.setDown(true);
      setSystemTime(new Date(Date.now() + 60_000));
      // An unknown kid triggers a fetch, which fails: known keys still verify.
      expect(await v.verify(await flaky.idToken({}, { kid: 'new' }))).toBeNull();
      expect(await v.verify(await flaky.idToken())).not.toBeNull();
      // Past max-age (3600 s) the keys are expired, and nothing replaces them.
      setSystemTime(new Date(Date.now() + 3_600_000));
      expect(await v.verify(await flaky.idToken())).toBeNull();
      flaky.setDown(false);
      setSystemTime(new Date(Date.now() + 31_000));
      expect(await v.verify(await flaky.idToken())).not.toBeNull();
    } finally {
      await flaky.stop();
    }
  });
});
