import { describe, expect, test } from 'bun:test';
import type { StandardSchemaV1 } from 'bunavel';
import { JwtService, type JwtAlgorithm, type JwtKey } from 'bunavel/auth';
import * as jose from 'jose';

const enc = new TextEncoder();
const subtle = crypto.subtle;

// RFC 7515 appendix A.1 (also RFC 7519 section 3.1): HS256.
const A1_KEY = {
  kty: 'oct',
  k: 'AyM1SysPpbyDfgZld3umj1qzKObwVMkoqQ-EstJQLr_T-1qS0gZH75aKtMN3Yj0iPS4hcgUuTwjAzZr1Z9CAow',
};
const A1_TOKEN =
  'eyJ0eXAiOiJKV1QiLA0KICJhbGciOiJIUzI1NiJ9' +
  '.eyJpc3MiOiJqb2UiLA0KICJleHAiOjEzMDA4MTkzODAsDQogImh0dHA6Ly9leGFtcGxlLmNvbS9pc19yb290Ijp0cnVlfQ' +
  '.dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
// RFC 7515 appendix A.3: ES256.
const A3_KEY = {
  kty: 'EC',
  crv: 'P-256',
  x: 'f83OJ3D2xF1Bg8vub9tLe1gHMzV76e8Tus9uPHvRVEU',
  y: 'x_FEzRu9m36HLN_tue659LNpXW6pCyStikYjKIWI5a0',
};
const A3_TOKEN =
  'eyJhbGciOiJFUzI1NiJ9' +
  '.eyJpc3MiOiJqb2UiLA0KICJleHAiOjEzMDA4MTkzODAsDQogImh0dHA6Ly9leGFtcGxlLmNvbS9pc19yb290Ijp0cnVlfQ' +
  '.DtEhU3ljbEg8L38VWAfUAqOyKAM6-Xx-F4GawxaepmXFCgfTjDxw5djxLa8ISlSApmWQxfKTUJqPP3-Kg6NU1Q';
// RFC 8037 appendix A.4: Ed25519 (its payload is text, not JSON).
const ED_KEY = { kty: 'OKP', crv: 'Ed25519', x: '11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo' };
const ED_TOKEN =
  'eyJhbGciOiJFZERTQSJ9.RXhhbXBsZSBvZiBFZDI1NTE5IHNpZ25pbmc' +
  '.hgyY0il_MGCjP0JzlnLWG1PPOt7-09PGcvMg3AIbQR6dWbhijcNR4ki4iylGjg5BhVsPt9g7sVvpAr_MuM0KAg';
const BEFORE_A1_EXP = new Date(1300819370 * 1000);

describe('RFC test vectors', () => {
  test('RFC 7515 A.1 / RFC 7519 3.1: HS256', async () => {
    const jwt = new JwtService({ keys: [{ alg: 'HS256', key: A1_KEY }] });
    const payload = await jwt.verify(A1_TOKEN, { currentDate: BEFORE_A1_EXP });

    expect(payload).toEqual({ iss: 'joe', exp: 1300819380, 'http://example.com/is_root': true });
    // The vector's token expired in 2011.
    await expect(jwt.verify(A1_TOKEN)).rejects.toMatchObject({ code: 'expired' });
  });

  test('RFC 7515 A.3: ES256', async () => {
    const jwt = new JwtService({ keys: [{ alg: 'ES256', key: A3_KEY }] });

    expect(await jwt.verify(A3_TOKEN, { currentDate: BEFORE_A1_EXP })).toMatchObject({
      iss: 'joe',
    });
  });

  test('RFC 8037 A.4: Ed25519 signature verifies (the payload is not a claims set)', async () => {
    const jwt = new JwtService({ keys: [{ alg: 'EdDSA', key: ED_KEY }] });

    await expect(jwt.verify(ED_TOKEN)).rejects.toMatchObject({ code: 'invalid_payload' });

    const tampered = ED_TOKEN.replace('.RXhh', '.RXho');

    await expect(jwt.verify(tampered)).rejects.toMatchObject({ code: 'invalid_signature' });
  });

  test('RFC 7638 3.1: the default kid is the JWK thumbprint', async () => {
    const n =
      '0vx7agoebGcQSuuPiLJXZptN9nndrQmbXEps2aiAFbWhM78LhWx4cbbfAAtVT86zwu1RK7aPFFxuhDR1L6tSoc_BJECPebWKRXjBZCiFV4n3oknjhMstn64tZ_2W-5JsGY4Hc5n9yBXArwl93lqt7_RN5w6Cf0h4QyQ5v-65YGjQR0_FDW2QvzqY368QQMicAtaSqzs8KJZgnYb9c7d0zgdAZHzu6qMQvRL5hajrn1n91CbOpbISD08qNLyrdkt-bFTWhAI4vMQFh6WeZu0fM4lFd2NcRwr3XPksINHaQ-G_xBniIqbw0Ls1jF44-csFCur-kEgU8awapJzKnqDKgw';
    const jwt = new JwtService({ keys: [{ alg: 'RS256', key: { kty: 'RSA', n, e: 'AQAB' } }] });

    expect((await jwt.jwks()).keys[0]!.kid).toBe('NzbLsXh8uDCcd-6MNwXF4W_7noWXFZAfHkxZsRGC9Xs');
  });
});

const ASYMMETRIC: JwtAlgorithm[] = [
  'RS256',
  'RS384',
  'RS512',
  'PS256',
  'PS384',
  'PS512',
  'ES256',
  'ES384',
  'ES512',
  'EdDSA',
  'Ed25519',
];
const HMAC: JwtAlgorithm[] = ['HS256', 'HS384', 'HS512'];

async function keyPair(alg: JwtAlgorithm): Promise<CryptoKeyPair> {
  return jose.generateKeyPair(alg, { extractable: true });
}

describe('sign and verify', () => {
  for (const alg of HMAC)
    test(`${alg} round trip, and interop with jose both ways`, async () => {
      const secret = crypto.getRandomValues(new Uint8Array(64));
      const jwt = new JwtService({ keys: [{ alg, key: secret }] });
      const token = await jwt.sign({ sub: 'u1', role: 'admin' });

      expect(await jwt.verify(token)).toMatchObject({ sub: 'u1', role: 'admin' });
      expect((await jose.jwtVerify(token, secret, { algorithms: [alg] })).payload.sub).toBe('u1');

      const theirs = await new jose.SignJWT({ sub: 'u2' })
        .setProtectedHeader({ alg })
        .setExpirationTime('1h')
        .sign(secret);

      expect((await jwt.verify(theirs)).sub).toBe('u2');
    });

  for (const alg of ASYMMETRIC)
    test(`${alg} round trip from PEM, JWK and CryptoKey, and interop with jose both ways`, async () => {
      const pair = await keyPair(alg);
      const pkcs8 = await jose.exportPKCS8(pair.privateKey);
      const spki = await jose.exportSPKI(pair.publicKey);
      const privateJwk = await jose.exportJWK(pair.privateKey);
      const forms: JwtKey['key'][] = [pkcs8, privateJwk, pair];

      for (const key of forms) {
        const jwt = new JwtService({ keys: [{ kid: 'k1', alg, key }] });
        const token = await jwt.sign({ sub: 'u1' }, { audience: 'api' });

        expect(await jwt.verify(token, { audience: 'api' })).toMatchObject({
          sub: 'u1',
          aud: 'api',
        });

        const { payload, protectedHeader } = await jose.jwtVerify(token, pair.publicKey, {
          algorithms: [alg],
          audience: 'api',
        });

        expect(payload.sub).toBe('u1');
        expect(protectedHeader).toEqual({ alg, typ: 'JWT', kid: 'k1' });
      }

      const verifier = new JwtService({ keys: [{ alg, key: spki }] });
      const theirs = await new jose.SignJWT({ sub: 'u2' })
        .setProtectedHeader({ alg })
        .setIssuedAt()
        .setExpirationTime('1h')
        .sign(pair.privateKey);

      expect((await verifier.verify(theirs)).sub).toBe('u2');
      await expect(verifier.sign({})).rejects.toThrow('no key can sign');
    });

  test('a non-extractable private CryptoKey signs when its publicKey is given', async () => {
    const { privateKey, publicKey } = await jose.generateKeyPair('EdDSA', { extractable: false });

    await expect(
      new JwtService({ keys: [{ alg: 'EdDSA', key: privateKey }] }).ready(),
    ).rejects.toThrow('pass its publicKey');

    const jwt = new JwtService({ keys: [{ alg: 'EdDSA', key: privateKey, publicKey }] });

    expect((await jwt.verify(await jwt.sign({ sub: 'x' }))).sub).toBe('x');
  });

  test('registered claims: defaults, per-call options, and the payload', async () => {
    const jwt = new JwtService({
      keys: [{ alg: 'HS256', key: 'a-secret-of-at-least-thirty-two-bytes!' }],
      issuer: 'https://id.example',
      audience: ['api', 'web'],
      expiresIn: '1h',
    });
    const before = Math.floor(Date.now() / 1000);
    const token = await jwt.sign(
      { custom: 1 },
      { subject: 'u1', jwtId: true, notBefore: 0, typ: 'at+jwt' },
    );
    const { header, payload } = await jwt.verifyComplete(token, { typ: 'application/AT+JWT' });

    expect(header).toEqual({ alg: 'HS256', typ: 'at+jwt' });
    expect(payload).toMatchObject({
      custom: 1,
      sub: 'u1',
      iss: 'https://id.example',
      aud: ['api', 'web'],
    });
    expect(payload.exp! - payload.iat!).toBe(3600);
    expect(payload.iat).toBeGreaterThanOrEqual(before);
    expect(payload.jti).toMatch(/^[0-9a-f-]{36}$/);

    const forever = await jwt.sign({}, { expiresIn: null, issuedAt: false });

    await expect(jwt.verify(forever)).rejects.toMatchObject({ code: 'invalid_claim' });
    expect(await jwt.verify(forever, { allowNoExpiry: true })).toEqual({
      iss: 'https://id.example',
      aud: ['api', 'web'],
    });
    // The payload's own exp is kept unless an option overrides it.
    const own = await jwt.sign({ exp: before + 10 });

    expect((await jwt.verify(own)).exp).toBe(before + 10);
    await expect(jwt.sign([] as unknown as object)).rejects.toThrow('plain object');
  });

  test('typed payloads and Standard Schema validation', async () => {
    const jwt = new JwtService({ keys: [{ alg: 'HS256', key: 'k'.repeat(32) }] });
    const schema: StandardSchemaV1<unknown, { userId: string; roles: string[] }> = {
      '~standard': {
        version: 1 as const,
        vendor: 'test',
        validate: (value: unknown) => {
          const v = value as { sub?: unknown; roles?: unknown };

          return typeof v.sub === 'string' && Array.isArray(v.roles)
            ? { value: { userId: v.sub, roles: v.roles as string[] } }
            : { issues: [{ message: 'bad claims' }] };
        },
      },
    };
    const good = await jwt.sign({ sub: 'u1', roles: ['admin'] });
    const claims: { userId: string; roles: string[] } = await jwt.verify(good, { schema });

    expect(claims).toEqual({ userId: 'u1', roles: ['admin'] });

    const bad = await jwt.sign({ sub: 'u1' });

    await expect(jwt.verify(bad, { schema })).rejects.toMatchObject({
      code: 'invalid_payload',
      description: 'The token payload failed validation',
    });
  });

  test('signatures are what the RFCs say: raw r||s for ECDSA, not DER', async () => {
    const jwt = new JwtService({ keys: [{ alg: 'ES384', key: await keyPair('ES384') }] });
    const token = await jwt.sign({});

    expect(Buffer.from(token.split('.')[2]!, 'base64url').byteLength).toBe(96);
  });

  test('works without the module: the payload and signing input are plain base64url JSON', async () => {
    const jwt = new JwtService({ keys: [{ alg: 'HS256', key: 's'.repeat(32) }] });
    const token = await jwt.sign({ n: 1 });
    const [h, p, s] = token.split('.') as [string, string, string];
    const key = await subtle.importKey(
      'raw',
      enc.encode('s'.repeat(32)),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign'],
    );
    const mac = Buffer.from(await subtle.sign('HMAC', key, enc.encode(`${h}.${p}`)));

    expect(mac.toString('base64url')).toBe(s);
    expect(JSON.parse(Buffer.from(p, 'base64url').toString())).toMatchObject({ n: 1 });
  });
});
