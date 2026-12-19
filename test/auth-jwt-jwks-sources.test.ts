import { afterAll, describe, expect, setSystemTime, test } from 'bun:test';
import { JwksError, JwtService } from 'bunavel/auth';
import { issuer, JWKS_URL, provider } from './fixtures/jwks';

const OTHER_URL = 'https://other.example/jwks.json';

afterAll(() => setSystemTime());

describe('several key sets', () => {
  test('an unreachable set does not fail tokens another set can verify', async () => {
    const a = await issuer('ES256', 'a');
    const down = provider([]);
    const up = provider([a.jwk]);

    down.state.fail = true;
    const jwt = new JwtService({
      jwks: [
        { url: OTHER_URL, fetch: down.fetch },
        { url: JWKS_URL, fetch: up.fetch },
      ],
    });

    expect((await jwt.verify(await a.sign())).sub).toBe('u1');
  });

  test('sets are asked lazily: one that verifies the token ends the search', async () => {
    const a = await issuer('ES256', 'a');
    const first = provider([a.jwk]);
    const second = provider([a.jwk]);
    const jwt = new JwtService({
      jwks: [
        { url: JWKS_URL, fetch: first.fetch },
        { url: OTHER_URL, fetch: second.fetch },
      ],
    });

    await jwt.verify(await a.sign());
    expect(second.state.calls).toBe(0);
  });

  test('key ids are unique per issuer only: two sets may both publish kid "1"', async () => {
    const a = await issuer('ES256', '1');
    const b = await issuer('ES256', '1');
    const first = provider([a.jwk]);
    const second = provider([b.jwk]);
    const jwt = new JwtService({
      jwks: [
        { url: JWKS_URL, fetch: first.fetch },
        { url: OTHER_URL, fetch: second.fetch },
      ],
    });

    expect((await jwt.verify(await a.sign())).sub).toBe('u1');
    expect((await jwt.verify(await b.sign())).sub).toBe('u1');

    const stranger = await issuer('ES256', '1');

    await expect(jwt.verify(await stranger.sign())).rejects.toMatchObject({
      code: 'invalid_signature',
    });
  });

  test('a key bound to another issuer passes the token on to the next set', async () => {
    const shared = await issuer('ES256', '1');
    const x = provider([shared.jwk]);
    const y = provider([shared.jwk]);
    const jwt = new JwtService({
      jwks: [
        { url: JWKS_URL, fetch: x.fetch, issuer: 'https://x.example/' },
        { url: OTHER_URL, fetch: y.fetch, issuer: 'https://y.example/' },
      ],
    });

    expect(await jwt.verify(await shared.sign({ iss: 'https://y.example/' }))).toBeDefined();
    await expect(
      jwt.verify(await shared.sign({ iss: 'https://z.example/' })),
    ).rejects.toMatchObject({ code: 'invalid_claim' });
  });

  test('JwksError only when no set produced a candidate and one failed', async () => {
    const a = await issuer('ES256', 'a');
    const down = provider([]);
    const empty = provider([]);

    down.state.fail = true;
    const jwt = new JwtService({
      jwks: [
        { url: JWKS_URL, fetch: empty.fetch },
        { url: OTHER_URL, fetch: down.fetch },
      ],
    });

    await expect(jwt.verify(await a.sign())).rejects.toBeInstanceOf(JwksError);
  });

  test("a set bound to an issuer only verifies that issuer's tokens", async () => {
    const a = await issuer('RS256', 'a');
    const idp = provider([a.jwk]);
    const jwt = new JwtService({
      jwks: { url: JWKS_URL, fetch: idp.fetch, issuer: 'https://id.example/' },
    });

    expect(await jwt.verify(await a.sign({ iss: 'https://id.example/' }))).toBeDefined();
    await expect(jwt.verify(await a.sign({ iss: 'https://evil.example/' }))).rejects.toMatchObject({
      code: 'invalid_claim',
    });
    await expect(jwt.verify(await a.sign())).rejects.toMatchObject({ code: 'invalid_claim' });
    expect(() => new JwtService({ jwks: { url: JWKS_URL, issuer: '' } })).toThrow('issuer');
  });
});

describe('key set fetching', () => {
  test('maxBytes must be a positive integer (NaN would switch the limit off)', () => {
    for (const maxBytes of [Number.NaN, Number.POSITIVE_INFINITY, 0, -1, 1.5])
      expect(() => new JwtService({ jwks: { url: JWKS_URL, maxBytes } })).toThrow(RangeError);
  });

  test('a UTF-8 byte order mark before the JSON is tolerated', async () => {
    const a = await issuer('EdDSA', 'a');
    const idp = provider([]);
    const json = new TextEncoder().encode(JSON.stringify({ keys: [a.jwk] }));

    idp.state.body = new Uint8Array([0xef, 0xbb, 0xbf, ...json]);
    const jwt = new JwtService({ jwks: { url: JWKS_URL, fetch: idp.fetch } });

    expect((await jwt.verify(await a.sign())).sub).toBe('u1');
  });

  test('stale-while-revalidate: an expired cache keeps verifying while one refetch runs', async () => {
    const a = await issuer('RS256', 'a');
    const idp = provider([a.jwk]);
    const jwt = new JwtService({
      jwks: { url: JWKS_URL, fetch: idp.fetch, cacheMaxAge: 60, cooldown: 1 },
    });
    const start = Date.now();

    await jwt.verify(await a.sign());

    let release!: () => void;

    idp.state.hold = new Promise((resolve) => (release = resolve));
    setSystemTime(start + 61_000);

    // The refetch is held open, yet both verifications finish on the cached keys.
    const token = await a.sign();

    expect((await jwt.verify(token)).sub).toBe('u1');
    expect((await jwt.verify(token)).sub).toBe('u1');
    expect(idp.state.calls).toBe(2);

    release();
    setSystemTime();
  });

  test('an unknown kid waits for the refetch', async () => {
    const a = await issuer('RS256', 'a');
    const b = await issuer('RS256', 'b');
    const idp = provider([a.jwk]);
    const jwt = new JwtService({ jwks: { url: JWKS_URL, fetch: idp.fetch, cooldown: 0 } });

    await jwt.verify(await a.sign());
    idp.state.keys = [a.jwk, b.jwk];
    expect((await jwt.verify(await b.sign())).sub).toBe('u1');
  });
});

describe('staleMaxAge', () => {
  const options = { url: JWKS_URL, cacheMaxAge: 60, staleMaxAge: 120, cooldown: 1 };

  test('past it, a key the provider stopped publishing no longer verifies', async () => {
    const a = await issuer('RS256', 'a');
    const b = await issuer('RS256', 'b');
    const idp = provider([a.jwk]);
    const jwt = new JwtService({ jwks: { ...options, fetch: idp.fetch } });
    const start = Date.now();

    await jwt.verify(await a.sign());
    // a is revoked; the app sits idle past staleMaxAge.
    idp.state.keys = [b.jwk];
    setSystemTime(start + 121_000);
    await expect(jwt.verify(await a.sign())).rejects.toMatchObject({ code: 'unknown_key' });
    setSystemTime();
  });

  test('past it, verify() waits for the refetch', async () => {
    const a = await issuer('RS256', 'a');
    const idp = provider([a.jwk]);
    const jwt = new JwtService({ jwks: { ...options, fetch: idp.fetch } });
    const start = Date.now();

    await jwt.verify(await a.sign());

    let release!: () => void;

    idp.state.hold = new Promise((resolve) => (release = resolve));
    setSystemTime(start + 121_000);

    let settled = false;
    const pending = jwt.verify(await a.sign()).then(() => (settled = true));

    await Bun.sleep(20);
    expect(settled).toBe(false);
    release();
    await pending;
    expect(settled).toBe(true);
    setSystemTime();
  });

  test('past it, an unreachable provider leaves the cached keys in use', async () => {
    const a = await issuer('RS256', 'a');
    const idp = provider([a.jwk]);
    const jwt = new JwtService({ jwks: { ...options, fetch: idp.fetch } });
    const start = Date.now();

    await jwt.verify(await a.sign());
    idp.state.fail = true;
    setSystemTime(start + 500_000);
    expect((await jwt.verify(await a.sign())).sub).toBe('u1');
    expect(idp.state.calls).toBe(2);
    setSystemTime();
  });

  test('it must be at least cacheMaxAge', () => {
    expect(
      () => new JwtService({ jwks: { url: JWKS_URL, cacheMaxAge: 60, staleMaxAge: 30 } }),
    ).toThrow(RangeError);
  });
});
