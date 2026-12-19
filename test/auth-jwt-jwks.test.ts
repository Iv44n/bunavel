import { afterAll, describe, expect, setSystemTime, test } from 'bun:test';
import { JwksError, JwtError, JwtService } from 'bunavel/auth';
import * as jose from 'jose';
import { issuer, JWKS_URL as URL_, provider } from './fixtures/jwks';

afterAll(() => setSystemTime());

describe('remote JWKS', () => {
  test('verifies tokens from the set, fetching once while cached', async () => {
    const a = await issuer('RS256', 'a');
    const idp = provider([a.jwk]);
    const jwt = new JwtService({ jwks: { url: URL_, fetch: idp.fetch } });
    const token = await a.sign();
    // Concurrent first lookups share one fetch.
    const [one, two] = await Promise.all([jwt.verify(token), jwt.verify(token)]);

    expect(one.sub).toBe('u1');
    expect(two.sub).toBe('u1');
    expect(idp.state.calls).toBe(1);
  });

  test('an unknown kid refetches the set (rotation), at most once per cooldown', async () => {
    const a = await issuer('ES256', 'a');
    const b = await issuer('EdDSA', 'b');
    const idp = provider([a.jwk]);
    const jwt = new JwtService({ jwks: { url: URL_, fetch: idp.fetch, cooldown: '30s' } });

    expect((await jwt.verify(await a.sign())).sub).toBe('u1');

    // The issuer rotates b in after we cached the set.
    idp.state.keys = [a.jwk, b.jwk];
    const start = Date.now();

    setSystemTime(start + 31_000);
    expect((await jwt.verify(await b.sign())).sub).toBe('u1');
    expect(idp.state.calls).toBe(2);

    // Made-up kids don't hammer the issuer: within the cooldown, no refetch.
    const ghost = await b.sign({}, { kid: 'ghost' });

    for (let i = 0; i < 5; i++)
      await expect(jwt.verify(ghost)).rejects.toMatchObject({ code: 'unknown_key' });

    expect(idp.state.calls).toBe(2);
    setSystemTime(start + 62_000);
    await expect(jwt.verify(ghost)).rejects.toMatchObject({ code: 'unknown_key' });
    expect(idp.state.calls).toBe(3);
    setSystemTime();
  });

  test('the set is refetched after cacheMaxAge; a failed refetch keeps the cached keys', async () => {
    const a = await issuer('RS256', 'a');
    const idp = provider([a.jwk]);
    const jwt = new JwtService({ jwks: { url: URL_, fetch: idp.fetch, cacheMaxAge: 60 } });
    const start = Date.now();

    await jwt.verify(await a.sign());
    setSystemTime(start + 61_000);
    idp.state.status = 503;
    expect((await jwt.verify(await a.sign())).sub).toBe('u1');
    expect(idp.state.calls).toBe(2);
    setSystemTime();
  });

  test('a set that never loaded is an error, not a 401', async () => {
    const a = await issuer('RS256', 'a');
    const idp = provider([a.jwk]);

    idp.state.status = 500;
    const jwt = new JwtService({ jwks: { url: URL_, fetch: idp.fetch } });
    const error = await jwt.verify(await a.sign()).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(JwksError);
    expect(error).not.toBeInstanceOf(JwtError);
    expect((error as Error).message).toContain('answered 500');
    // Within the cooldown it doesn't retry.
    await expect(jwt.verify(await a.sign())).rejects.toThrow('unavailable');
    expect(idp.state.calls).toBe(1);
  });

  test('oversized and invalid responses', async () => {
    const a = await issuer('RS256', 'a');
    const idp = provider([a.jwk]);
    const small = new JwtService({ jwks: { url: URL_, fetch: idp.fetch, maxBytes: 100 } });

    await expect(small.verify(await a.sign())).rejects.toThrow('larger than 100 bytes');

    const idp2 = provider([]);

    idp2.state.body = '{"nope":true}';
    const jwt = new JwtService({ jwks: { url: URL_, fetch: idp2.fetch } });

    await expect(jwt.verify(await a.sign())).rejects.toThrow('did not return a key set');
  });

  test('symmetric, private, encryption-only and unusable entries are ignored', async () => {
    const a = await issuer('RS256', 'a');
    const secret = new TextEncoder().encode('s'.repeat(32));
    const idp = provider([
      { kty: 'oct', kid: 'hs', alg: 'HS256', k: Buffer.from(secret).toString('base64url') },
      { ...(await jose.exportJWK(a.pair.privateKey)), kid: 'priv', alg: 'RS256' },
      { ...a.jwk, kid: 'enc', use: 'enc' },
      { kty: 'EC', crv: 'P-256', kid: 'broken', x: 'AA', y: 'AA' },
      { kty: 'OKP', crv: 'X25519', kid: 'x', x: 'AA' },
      a.jwk,
    ]);
    const jwt = new JwtService({ jwks: { url: URL_, fetch: idp.fetch } });
    const hmac = await new jose.SignJWT({})
      .setProtectedHeader({ alg: 'HS256', kid: 'hs' })
      .setExpirationTime('1m')
      .sign(secret);

    // An attacker who can read the public set can't sign with a secret published in it.
    await expect(jwt.verify(hmac)).rejects.toMatchObject({ code: 'unknown_key' });
    await expect(jwt.verify(await a.sign({}, { kid: 'priv' }))).rejects.toMatchObject({
      code: 'unknown_key',
    });
    await expect(jwt.verify(await a.sign({}, { kid: 'enc' }))).rejects.toMatchObject({
      code: 'unknown_key',
    });
    expect((await jwt.verify(await a.sign())).sub).toBe('u1');
  });

  test('a key without alg: EC by its curve, RSA by rsaAlgorithms', async () => {
    const rsa = await issuer('RS256', 'r');
    const { alg: _alg, ...bare } = rsa.jwk;
    const pss = await new jose.SignJWT({})
      .setProtectedHeader({ alg: 'PS256', kid: 'r' })
      .setExpirationTime('1m')
      .sign(
        await crypto.subtle.importKey(
          'jwk',
          { ...(await jose.exportJWK(rsa.pair.privateKey)), alg: 'PS256' },
          { name: 'RSA-PSS', hash: 'SHA-256' },
          false,
          ['sign'],
        ),
      );
    const idp = provider([bare]);
    const rs256Only = new JwtService({ jwks: { url: URL_, fetch: idp.fetch } });

    await expect(rs256Only.verify(pss)).rejects.toMatchObject({ code: 'algorithm_not_allowed' });
    expect(await rs256Only.verify(await rsa.sign())).toBeDefined();

    const both = new JwtService({
      jwks: { url: URL_, fetch: idp.fetch, rsaAlgorithms: ['RS256', 'PS256'] },
    });

    expect(await both.verify(pss)).toBeDefined();
  });

  test('local keys and remote sets together', async () => {
    const remote = await issuer('ES256', 'remote');
    const idp = provider([remote.jwk]);
    const jwt = new JwtService({
      keys: [{ kid: 'local', alg: 'HS256', key: 'l'.repeat(32) }],
      jwks: [{ url: URL_, fetch: idp.fetch }],
    });

    expect(await jwt.verify(await jwt.sign({ sub: 'me' }))).toMatchObject({ sub: 'me' });
    expect(idp.state.calls).toBe(0);
    expect((await jwt.verify(await remote.sign())).sub).toBe('u1');
  });

  test('only https URLs, except for localhost', () => {
    expect(() => new JwtService({ jwks: 'http://id.example/jwks' })).toThrow('https:');
    expect(() => new JwtService({ jwks: 'http://localhost:1/jwks' })).not.toThrow();
    expect(() => new JwtService({ jwks: { url: URL_, rsaAlgorithms: ['ES256'] } })).toThrow(
      'non-RSA',
    );
  });

  test('over real HTTP: served by Bun.serve, redirects refused', async () => {
    const a = await issuer('EdDSA', 'a');

    using server = Bun.serve({
      port: 0,
      routes: {
        '/jwks': Response.json({ keys: [a.jwk] }),
        '/moved': Response.redirect('/jwks', 302),
      },
    });
    const good = new JwtService({ jwks: `http://localhost:${server.port}/jwks` });
    const moved = new JwtService({ jwks: `http://localhost:${server.port}/moved` });

    expect((await good.verify(await a.sign())).sub).toBe('u1');
    await expect(moved.verify(await a.sign())).rejects.toBeInstanceOf(JwksError);
  });
});
