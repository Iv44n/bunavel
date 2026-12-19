import { describe, expect, test } from 'bun:test';
import { JwtService, type JwtAlgorithm } from 'bunavel/auth';
import * as jose from 'jose';
import { SECRET } from './fixtures/jwt';

async function keyPair(alg: JwtAlgorithm): Promise<CryptoKeyPair> {
  return jose.generateKeyPair(alg, { extractable: true });
}

describe('keys', () => {
  test('key rotation by kid: old tokens verify, new ones use the signing key', async () => {
    const old = { kid: '2024', alg: 'HS256' as const, key: 'o'.repeat(32) };
    const current = { kid: '2025', alg: 'HS256' as const, key: 'n'.repeat(32) };
    const before = new JwtService({ keys: [old] });
    const oldToken = await before.sign({ sub: 'u1' });
    const after = new JwtService({ keys: [old, current], signingKey: '2025' });
    const newToken = await after.sign({ sub: 'u1' });

    expect(jose.decodeProtectedHeader(oldToken).kid).toBe('2024');
    expect(jose.decodeProtectedHeader(newToken).kid).toBe('2025');
    expect((await after.verify(oldToken)).sub).toBe('u1');
    expect((await after.verify(newToken)).sub).toBe('u1');
    expect(await after.verify(await after.sign({}, { kid: '2024' }))).toBeDefined();
    // Once dropped, the old key's tokens no longer verify.
    await expect(new JwtService({ keys: [current] }).verify(oldToken)).rejects.toMatchObject({
      code: 'unknown_key',
    });
  });

  test('a token without a kid is tried against every key of its algorithm', async () => {
    const a = crypto.getRandomValues(new Uint8Array(32));
    const b = crypto.getRandomValues(new Uint8Array(32));
    const theirs = await new jose.SignJWT({ sub: 'u' })
      .setProtectedHeader({ alg: 'HS256' })
      .setExpirationTime('1h')
      .sign(b);
    const jwt = new JwtService({
      keys: [
        { kid: 'a', alg: 'HS256', key: a },
        { kid: 'b', alg: 'HS256', key: b },
      ],
    });

    expect((await jwt.verify(theirs)).sub).toBe('u');
  });

  test('jwks() lists public keys only, and jose verifies against it', async () => {
    const ed = await keyPair('EdDSA');
    const es = await keyPair('ES256');
    const jwt = new JwtService({
      keys: [
        { kid: 'ed', alg: 'EdDSA', key: ed },
        { kid: 'es', alg: 'ES256', key: es, publish: false },
        { kid: 'hs', alg: 'HS256', key: 'h'.repeat(32) },
      ],
    });
    const set = await jwt.jwks();

    expect(set.keys).toHaveLength(1);
    expect(set.keys[0]).toEqual({
      kty: 'OKP',
      crv: 'Ed25519',
      x: expect.any(String),
      kid: 'ed',
      alg: 'EdDSA',
      use: 'sig',
    });

    const token = await jwt.sign({ sub: 'u1' });
    const { payload } = await jose.jwtVerify(
      token,
      jose.createLocalJWKSet(set as jose.JSONWebKeySet),
    );

    expect(payload.sub).toBe('u1');
  });

  test("a JWK's own kid names the key; the entry's kid wins over it", async () => {
    const pair = await keyPair('ES256');
    const jwk = { ...(await jose.exportJWK(pair.privateKey)), kid: 'from-jwk' };
    const own = new JwtService({ keys: [{ alg: 'ES256', key: jwk }] });
    const over = new JwtService({ keys: [{ kid: 'entry', alg: 'ES256', key: jwk }] });

    expect(jose.decodeProtectedHeader(await own.sign({})).kid).toBe('from-jwk');
    expect((await own.jwks()).keys[0]!.kid).toBe('from-jwk');
    expect(jose.decodeProtectedHeader(await over.sign({})).kid).toBe('entry');
    await expect(
      new JwtService({ keys: [{ alg: 'ES256', key: { ...jwk, kid: 'a"b' } }] }).ready(),
    ).rejects.toThrow('kid');
  });

  test('signingKey picks the signing key when a public key shares its kid', async () => {
    const ed = await keyPair('EdDSA');
    const es = await keyPair('ES256');
    const jwt = new JwtService({
      keys: [
        { kid: 'k', alg: 'EdDSA', key: await jose.exportJWK(ed.publicKey) },
        { kid: 'k', alg: 'ES256', key: es },
      ],
      signingKey: 'k',
    });
    const token = await jwt.sign({});

    expect(jose.decodeProtectedHeader(token).alg).toBe('ES256');
    expect(await jwt.verify(token)).toBeDefined();

    const twice = new JwtService({
      keys: [
        { kid: 'k', alg: 'EdDSA', key: ed },
        { kid: 'k', alg: 'ES256', key: es },
      ],
      signingKey: 'k',
    });

    await expect(twice.ready()).rejects.toThrow('names 2 keys that can sign');
  });

  test('private keys are held non-extractable; the public half is still published', async () => {
    const pair = await keyPair('RS256');
    const forms = [await jose.exportPKCS8(pair.privateKey), await jose.exportJWK(pair.privateKey)];

    for (const key of forms) {
      const jwt = new JwtService({ keys: [{ kid: 'r', alg: 'RS256', key }] });
      const token = await jwt.sign({ sub: 'u' });

      expect((await jwt.jwks()).keys[0]).toMatchObject({ kty: 'RSA', kid: 'r' });
      expect((await jose.jwtVerify(token, pair.publicKey)).payload.sub).toBe('u');
    }
  });
});

describe('key configuration', () => {
  test('bad keys fail at ready(), saying which and why', async () => {
    const rsa1024 = await crypto.subtle.generateKey(
      {
        name: 'RSASSA-PKCS1-v1_5',
        modulusLength: 1024,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: 'SHA-256',
      },
      true,
      ['sign', 'verify'],
    );
    const ec = await jose.generateKeyPair('ES256', { extractable: true });
    const cases: [ConstructorParameters<typeof JwtService>[0], string][] = [
      [{ keys: [{ alg: 'HS256', key: 'short' }] }, 'keys[0] is 5 bytes; HS256 needs at least 32'],
      [{ keys: [{ alg: 'HS512', key: 'k'.repeat(32) }] }, 'HS512 needs at least 64'],
      [{ keys: [{ alg: 'RS256', key: rsa1024 as CryptoKeyPair }] }, 'at least 2048'],
      [{ keys: [{ alg: 'RS256', key: ec }] }, 'another algorithm'],
      [{ keys: [{ alg: 'ES384', key: await jose.exportJWK(ec.publicKey) }] }, 'not EC P-384'],
      [
        {
          keys: [
            {
              alg: 'ES256',
              key: '-----BEGIN EC PRIVATE KEY-----\nAAAA\n-----END EC PRIVATE KEY-----',
            },
          ],
        },
        'convert it to PKCS#8',
      ],
      [{ keys: [{ alg: 'ES256', key: 'not a pem' }] }, 'must be a PEM'],
      [{ keys: [{ alg: 'none' as 'HS256', key: SECRET }] }, 'unsupported alg'],
      [{ keys: [{ kid: 'a"b', alg: 'HS256', key: SECRET }] }, 'kid'],
      [
        {
          keys: [
            { kid: 'a', alg: 'HS256', key: SECRET },
            { kid: 'a', alg: 'HS256', key: SECRET },
          ],
        },
        'two keys share kid',
      ],
      [{ keys: [{ alg: 'HS256', key: SECRET }], signingKey: 'nope' }, 'signingKey'],
      // A public key used as an HMAC secret is the algorithm-confusion mistake.
      [{ keys: [{ alg: 'HS256', key: await jose.exportSPKI(ec.publicKey) }] }, 'is a PEM key'],
    ];

    for (const [options, message] of cases)
      await expect(new JwtService(options).ready()).rejects.toThrow(message);

    expect(() => new JwtService({})).toThrow('give keys, jwks, or both');
    expect(
      () => new JwtService({ keys: [{ alg: 'HS256', key: SECRET }], expiresIn: '1y' }),
    ).toThrow("a string like '15m'");
    expect(() => new JwtService({ keys: [{ alg: 'HS256', key: SECRET }], issuer: '' })).toThrow(
      'non-empty',
    );
  });
});
