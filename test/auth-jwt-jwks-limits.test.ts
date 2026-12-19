import { afterAll, describe, expect, setSystemTime, test } from 'bun:test';
import { JwksError, JwtService } from 'bunavel/auth';
import * as jose from 'jose';
import { issuer, JWKS_URL, provider } from './fixtures/jwks';

afterAll(() => setSystemTime());

const options = { url: JWKS_URL, cacheMaxAge: 60, staleMaxAge: 120, cooldown: 1 };

describe('when refreshing fails', () => {
  test('404 and 410 drop the cached keys at once', async () => {
    for (const status of [404, 410]) {
      const a = await issuer('RS256', 'a');
      const idp = provider([a.jwk]);
      const jwt = new JwtService({ jwks: { ...options, fetch: idp.fetch } });
      const start = Date.now();

      await jwt.verify(await a.sign());
      idp.state.status = status;
      setSystemTime(start + 61_000);
      // Still cached: this one verifies while the background refetch learns the set is gone.
      expect(await jwt.verify(await a.sign())).toBeDefined();
      await Bun.sleep(5);
      await expect(jwt.verify(await a.sign())).rejects.toBeInstanceOf(JwksError);
      setSystemTime();
    }
  });

  test('after a 404 drops the keys, the next lookup retries without waiting for the cooldown', async () => {
    const a = await issuer('RS256', 'a');
    const idp = provider([a.jwk]);
    // The default 30s cooldown.
    const jwt = new JwtService({ jwks: { url: JWKS_URL, cacheMaxAge: 60, fetch: idp.fetch } });
    const start = Date.now();

    await jwt.verify(await a.sign());
    idp.state.status = 404;
    setSystemTime(start + 61_000);
    expect(await jwt.verify(await a.sign())).toBeDefined();
    await Bun.sleep(5);
    expect(idp.state.calls).toBe(2);

    // The blip is over: the very next request refetches and verifies, inside the cooldown.
    idp.state.status = 200;
    setSystemTime(start + 62_000);
    expect(await jwt.verify(await a.sign())).toBeDefined();
    expect(idp.state.calls).toBe(3);
    setSystemTime();
  });

  test('a set that stays gone is refetched at most once per cooldown', async () => {
    const a = await issuer('RS256', 'a');
    const idp = provider([a.jwk]);
    const jwt = new JwtService({ jwks: { url: JWKS_URL, cacheMaxAge: 60, fetch: idp.fetch } });
    const start = Date.now();

    await jwt.verify(await a.sign());
    idp.state.status = 410;
    setSystemTime(start + 61_000);
    await jwt.verify(await a.sign());
    await Bun.sleep(5);
    // The one immediate retry, then the cooldown holds.
    await expect(jwt.verify(await a.sign())).rejects.toBeInstanceOf(JwksError);
    await expect(jwt.verify(await a.sign())).rejects.toBeInstanceOf(JwksError);
    expect(idp.state.calls).toBe(3);
    setSystemTime();
  });

  test('5xx, 429 and network errors keep the keys, up to maxStaleOnError', async () => {
    const a = await issuer('RS256', 'a');
    const idp = provider([a.jwk]);
    const jwt = new JwtService({
      jwks: { ...options, fetch: idp.fetch, maxStaleOnError: 300 },
    });
    const start = Date.now();

    await jwt.verify(await a.sign());
    idp.state.status = 503;
    setSystemTime(start + 200_000);
    expect(await jwt.verify(await a.sign())).toBeDefined();
    idp.state.status = 429;
    setSystemTime(start + 250_000);
    expect(await jwt.verify(await a.sign())).toBeDefined();
    idp.state.fail = true;
    setSystemTime(start + 299_000);
    expect(await jwt.verify(await a.sign())).toBeDefined();

    // Unrefreshed for longer than maxStaleOnError: fail closed (a 500, not a 401).
    setSystemTime(start + 301_000);
    await expect(jwt.verify(await a.sign())).rejects.toThrow('maxStaleOnError');

    // The provider comes back: verifying works again.
    idp.state.fail = false;
    idp.state.status = 200;
    setSystemTime(start + 303_000);
    expect(await jwt.verify(await a.sign())).toBeDefined();
    setSystemTime();
  });

  test('maxStaleOnError: Infinity keeps the keys for as long as the provider is down', async () => {
    const a = await issuer('RS256', 'a');
    const idp = provider([a.jwk]);
    const jwt = new JwtService({
      jwks: { ...options, fetch: idp.fetch, maxStaleOnError: Number.POSITIVE_INFINITY },
    });
    const start = Date.now();

    await jwt.verify(await a.sign());
    idp.state.fail = true;
    setSystemTime(start + 30 * 86_400_000);
    expect(await jwt.verify(await a.sign())).toBeDefined();
    setSystemTime();
  });

  test('unset, maxStaleOnError stretches to a staleMaxAge past 24 hours', async () => {
    const a = await issuer('RS256', 'a');
    const idp = provider([a.jwk]);
    // staleMaxAge defaults to 2 days here.
    const jwt = new JwtService({ jwks: { url: JWKS_URL, cacheMaxAge: '1d', fetch: idp.fetch } });
    const start = Date.now();

    await jwt.verify(await a.sign());
    idp.state.status = 503;
    setSystemTime(start + 47 * 3_600_000);
    expect(await jwt.verify(await a.sign())).toBeDefined();
    setSystemTime(start + 49 * 3_600_000);
    await expect(jwt.verify(await a.sign())).rejects.toBeInstanceOf(JwksError);
    setSystemTime();
  });

  test('an explicit maxStaleOnError must be at least staleMaxAge', () => {
    expect(() => new JwtService({ jwks: { ...options, maxStaleOnError: 100 } })).toThrow(
      RangeError,
    );
  });

  test('a source failure is reported ahead of invalid_signature', async () => {
    const local = await jose.generateKeyPair('ES256', { extractable: true });
    const forger = await issuer('ES256', 'x');
    const down = provider([]);

    down.state.fail = true;
    const jwt = new JwtService({
      keys: [{ kid: 'x', alg: 'ES256', key: local }],
      jwks: { url: JWKS_URL, fetch: down.fetch },
    });

    // The local key x doesn't verify it; the remote set that might have can't be read.
    await expect(jwt.verify(await forger.sign())).rejects.toBeInstanceOf(JwksError);
  });
});

describe('limits', () => {
  test('a key set with more than 100 entries is refused', async () => {
    const a = await issuer('EdDSA', 'a');
    const idp = provider(Array.from({ length: 101 }, (_, i) => ({ ...a.jwk, kid: `k${i}` })));
    const jwt = new JwtService({ jwks: { url: JWKS_URL, fetch: idp.fetch } });

    await expect(jwt.verify(await a.sign({}, { kid: 'k0' }))).rejects.toThrow('at most 100');

    idp.state.keys = idp.state.keys.slice(0, 100);
    const ok = new JwtService({ jwks: { url: JWKS_URL, fetch: idp.fetch } });

    expect(await ok.verify(await a.sign({}, { kid: 'k99' }))).toBeDefined();
  });

  test('a token without a kid is checked against at most 16 keys', async () => {
    const secrets = Array.from({ length: 20 }, () => crypto.getRandomValues(new Uint8Array(32)));
    const jwt = new JwtService({ keys: secrets.map((key) => ({ alg: 'HS256' as const, key })) });
    // No kid: every key of the algorithm is a candidate, in order.
    const signWith = (secret: Uint8Array<ArrayBuffer>) =>
      new jose.SignJWT({})
        .setProtectedHeader({ alg: 'HS256' })
        .setExpirationTime('1m')
        .sign(secret);

    expect(await jwt.verify(await signWith(secrets[15]!))).toBeDefined();
    // Told apart from a forged signature: the description asks for a kid.
    await expect(jwt.verify(await signWith(secrets[16]!))).rejects.toMatchObject({
      code: 'unknown_key',
      description: expect.stringContaining('no kid'),
    });
    await expect(
      jwt.verify(await signWith(crypto.getRandomValues(new Uint8Array(32)))),
    ).rejects.toMatchObject({ code: 'unknown_key' });
  });

  test('keys named by the token kid are tried past the cap', async () => {
    const loose = Array.from({ length: 20 }, () => ({
      alg: 'HS256' as const,
      key: crypto.getRandomValues(new Uint8Array(32)),
    }));
    const mine = crypto.getRandomValues(new Uint8Array(32));
    // Kid-less keys match any kid, and come first.
    const jwt = new JwtService({ keys: [...loose, { kid: 'mine', alg: 'HS256', key: mine }] });
    const token = await new jose.SignJWT({})
      .setProtectedHeader({ alg: 'HS256', kid: 'mine' })
      .setExpirationTime('1m')
      .sign(mine);

    expect(await jwt.verify(token)).toBeDefined();

    const forged = await new jose.SignJWT({})
      .setProtectedHeader({ alg: 'HS256', kid: 'mine' })
      .setExpirationTime('1m')
      .sign(crypto.getRandomValues(new Uint8Array(32)));

    // Its own key was tried and refused: a bad signature, not the cap.
    await expect(jwt.verify(forged)).rejects.toMatchObject({ code: 'invalid_signature' });
  });
});
