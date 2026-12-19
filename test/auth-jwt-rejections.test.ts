import { describe, expect, test } from 'bun:test';
import { JwtService } from 'bunavel/auth';
import * as jose from 'jose';
import { b64, forge, hs, now, rejects, SECRET } from './fixtures/jwt';

describe('token shape', () => {
  test('alg none, in any case, is refused even with an empty signature', async () => {
    const payload = b64(JSON.stringify({ sub: 'admin', exp: now() + 60 }));

    for (const alg of ['none', 'None', 'NONE'])
      await rejects(`${b64(JSON.stringify({ alg }))}.${payload}.`, 'unsupported_algorithm');
  });

  test('unknown algorithms, crit extensions and JWE are refused', async () => {
    await rejects(forge({ alg: 'HS1' }, { exp: now() + 60 }), 'unsupported_algorithm');
    await rejects(forge({ alg: 'toString' }, { exp: now() + 60 }), 'unsupported_algorithm');
    await rejects(
      forge({ alg: 'HS256', crit: ['b64'], b64: false }, { exp: now() + 60 }),
      'unsupported_algorithm',
    );
    await rejects('a.b.c.d.e', 'malformed');
  });

  test('malformed tokens', async () => {
    const good = await hs.sign({ sub: 'u' });
    const [h, p, s] = good.split('.') as [string, string, string];

    for (const token of [
      '',
      'abc',
      `${h}.${p}`,
      `${h}.${p}.${s}.x`,
      `${h}=.${p}.${s}`, // padding
      `${h}.${p}.${s.replace(/.$/, '+')}`, // the base64 (not base64url) alphabet
      `${h} .${p}.${s}`,
      `${b64('not json')}.${p}.${s}`,
      `${b64('[1]')}.${p}.${s}`,
      `${b64(JSON.stringify({ alg: 'HS256', kid: 7 }))}.${p}.${s}`,
      `${b64(new Uint8Array([0xff, 0xfe]))}.${p}.${s}`, // not UTF-8
    ])
      await rejects(token, 'malformed');

    await rejects(42 as unknown as string, 'malformed');
  });

  test('a non-canonical last base64url character is refused', async () => {
    const good = await hs.sign({ sub: 'u' });
    const [h, p, s] = good.split('.') as [string, string, string];
    // 32 bytes of HMAC: the last character carries 2 unused bits, so A and B spell the same bytes.
    const last = s.at(-1)!;
    const twin = String.fromCharCode(last.charCodeAt(0) ^ 1);

    await rejects(`${h}.${p}.${s.slice(0, -1)}${twin}`, 'malformed');
  });

  test('tokens over maxTokenLength are not parsed', async () => {
    const jwt = new JwtService({ keys: [{ alg: 'HS256', key: SECRET }], maxTokenLength: 200 });
    const big = await jwt.sign({ blob: 'x'.repeat(300) });

    await rejects(big, 'too_large', undefined, jwt);
    expect(() => new JwtService({ keys: [], jwks: [], maxTokenLength: 0 })).toThrow();
  });

  test('a payload that is not a JSON object', async () => {
    await rejects(forge({ alg: 'HS256' }, [1, 2]), 'invalid_payload');
    await rejects(forge({ alg: 'HS256' }, 'text'), 'invalid_payload');
  });
});

describe('signatures and keys', () => {
  test('a tampered payload or a different key', async () => {
    const token = await hs.sign({ sub: 'user' });
    const [h, , s] = token.split('.') as [string, string, string];
    const evil = b64(JSON.stringify({ sub: 'admin', exp: now() + 60 }));

    await rejects(`${h}.${evil}.${s}`, 'invalid_signature');
    await rejects(
      forge({ alg: 'HS256' }, { exp: now() + 60 }, 'x'.repeat(32)),
      'invalid_signature',
    );
  });

  test('algorithm confusion: an HMAC token keyed with the public key is refused', async () => {
    const pair = await jose.generateKeyPair('RS256', { extractable: true });
    const spki = await jose.exportSPKI(pair.publicKey);
    const jwt = new JwtService({ keys: [{ alg: 'RS256', key: spki }] });
    const payload = { sub: 'admin', exp: now() + 60 };

    // The classic attack: sign HS256 with the PEM text (or the key's DER) as the HMAC secret.
    await rejects(forge({ alg: 'HS256' }, payload, spki), 'algorithm_not_allowed', undefined, jwt);

    const der = Buffer.from(spki.replace(/-----[^-]+-----|\s/g, ''), 'base64');

    await rejects(forge({ alg: 'HS256' }, payload, der), 'algorithm_not_allowed', undefined, jwt);
  });

  test('every key is pinned to its algorithm', async () => {
    const pair = await jose.generateKeyPair('RS256', { extractable: true });
    const jwt = new JwtService({ keys: [{ kid: 'rsa', alg: 'RS256', key: pair }] });
    // A PS256 signature by the same RSA key is still refused: the key is pinned to RS256.
    const pss = await new jose.SignJWT({ exp: now() + 60 })
      .setProtectedHeader({ alg: 'PS256', kid: 'rsa' })
      .sign(
        await crypto.subtle.importKey(
          'jwk',
          { ...(await jose.exportJWK(pair.privateKey)), alg: 'PS256' },
          { name: 'RSA-PSS', hash: 'SHA-256' },
          false,
          ['sign'],
        ),
      );

    await rejects(pss, 'algorithm_not_allowed', undefined, jwt);
  });

  test('EdDSA and Ed25519 are the same algorithm in algorithms', async () => {
    const jwt = new JwtService({
      keys: [{ alg: 'EdDSA', key: await jose.generateKeyPair('EdDSA', { extractable: true }) }],
    });
    const token = await jwt.sign({});

    expect(await jwt.verify(token, { algorithms: ['Ed25519'] })).toBeDefined();
    await rejects(token, 'algorithm_not_allowed', { algorithms: ['ES256'] }, jwt);
  });

  test('verify() can narrow the algorithms further', async () => {
    await rejects(hs.sign({}), 'algorithm_not_allowed', { algorithms: ['HS512'] });
    expect(await hs.verify(await hs.sign({ a: 1 }), { algorithms: ['HS256'] })).toMatchObject({
      a: 1,
    });
  });

  test('an unknown kid', async () => {
    const jwt = new JwtService({ keys: [{ kid: 'k1', alg: 'HS256', key: SECRET }] });

    await rejects(forge({ alg: 'HS256', kid: 'k2' }, { exp: now() + 60 }), 'unknown_key', {}, jwt);
  });

  test('a DER-encoded or truncated ECDSA signature', async () => {
    const pair = await jose.generateKeyPair('ES256', { extractable: true });
    const jwt = new JwtService({ keys: [{ alg: 'ES256', key: pair }] });
    const token = await jwt.sign({});
    const [h, p, s] = token.split('.') as [string, string, string];
    const raw = Buffer.from(s, 'base64url');

    await rejects(`${h}.${p}.${b64(raw.subarray(0, 63))}`, 'invalid_signature', {}, jwt);
    await rejects(`${h}.${p}.${b64(Buffer.concat([raw, raw]))}`, 'invalid_signature', {}, jwt);
  });
});

describe('errors', () => {
  test('a JwtError is a 401 with a Bearer invalid_token challenge', async () => {
    const res = (await rejects('x.y.z', 'malformed')).toResponse();

    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toBe(
      'Bearer error="invalid_token", error_description="The token is not a compact JWS"',
    );
    expect(await res.json()).toEqual({
      statusCode: 401,
      message: 'The token is not a compact JWS',
      error: 'invalid_token',
    });
  });
});
