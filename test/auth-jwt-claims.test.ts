import { describe, expect, test } from 'bun:test';
import { JwtService } from 'bunavel/auth';
import { forge, hs, now, rejects, SECRET } from './fixtures/jwt';

describe('claims', () => {
  const at = (seconds: number) => new Date(seconds * 1000);

  test('exp and nbf, with clock tolerance', async () => {
    const t = now();
    const expired = await forge({ alg: 'HS256' }, { exp: t - 10 });
    const early = await forge({ alg: 'HS256' }, { exp: t + 60, nbf: t + 10 });

    await rejects(expired, 'expired');
    await rejects(forge({ alg: 'HS256' }, { exp: t }), 'expired', { currentDate: at(t) });
    await rejects(early, 'not_yet_valid');

    for (const token of [expired, early])
      expect(await hs.verify(token, { clockTolerance: '15s' })).toBeDefined();

    const lenient = new JwtService({ keys: [{ alg: 'HS256', key: SECRET }], clockTolerance: 30 });

    expect(await lenient.verify(expired)).toBeDefined();
  });

  test('a token without exp is refused unless allowed', async () => {
    const token = await forge({ alg: 'HS256' }, { sub: 'u' });

    await rejects(token, 'invalid_claim');
    expect(await hs.verify(token, { allowNoExpiry: true })).toEqual({ sub: 'u' });
  });

  test('a future iat (clock skew at sign-in) is fine unless maxAge is set', async () => {
    const t = now();
    const future = await forge({ alg: 'HS256' }, { exp: t + 60, iat: t + 1 });

    expect(await hs.verify(future)).toMatchObject({ iat: t + 1 });
    await rejects(future, 'invalid_claim', { maxAge: '1h' });
    expect(await hs.verify(future, { maxAge: '1h', clockTolerance: 5 })).toBeDefined();
  });

  test('an invalid currentDate throws rather than switching the time checks off', async () => {
    const expired = await forge({ alg: 'HS256' }, { exp: now() - 10 });

    await expect(hs.verify(expired, { currentDate: new Date(Number.NaN) })).rejects.toThrow(
      RangeError,
    );
  });

  test('an issuer requirement refuses tokens without iss; empty issuers and audiences throw', async () => {
    const noIss = await forge({ alg: 'HS256' }, { exp: now() + 60 });

    await rejects(noIss, 'invalid_claim', { issuer: 'https://id.example' });

    for (const options of [{ issuer: '' }, { issuer: [] }, { audience: '' }, { audience: [''] }])
      await expect(hs.verify(noIss, options)).rejects.toThrow(TypeError);

    expect(() => new JwtService({ keys: [{ alg: 'HS256', key: SECRET }], audience: [] })).toThrow(
      'non-empty',
    );
  });

  test('maxAge needs a recent iat', async () => {
    const t = now();

    await rejects(forge({ alg: 'HS256' }, { exp: t + 60, iat: t - 120 }), 'expired', {
      maxAge: '1m',
    });
    await rejects(forge({ alg: 'HS256' }, { exp: t + 60 }), 'invalid_claim', { maxAge: 60 });
  });

  test('iss, aud, sub, jti, typ and required claims', async () => {
    const token = await forge(
      { alg: 'HS256', typ: 'JWT' },
      { exp: now() + 60, iss: 'a', aud: ['x', 'y'], sub: 's', jti: 'j' },
    );

    expect(
      await hs.verify(token, {
        issuer: ['b', 'a'],
        audience: 'y',
        subject: 's',
        jwtId: 'j',
        typ: 'jwt',
        requiredClaims: ['sub', 'jti'],
      }),
    ).toBeDefined();

    await rejects(token, 'invalid_claim', { issuer: 'b' });
    await rejects(token, 'invalid_claim', { audience: ['z'] });
    await rejects(token, 'invalid_claim', { subject: 't' });
    await rejects(token, 'invalid_claim', { jwtId: 'k' });
    await rejects(token, 'invalid_claim', { typ: 'at+jwt' });
    await rejects(token, 'invalid_claim', { requiredClaims: ['nonce'] });

    const strict = new JwtService({ keys: [{ alg: 'HS256', key: SECRET }], issuer: 'c' });

    await rejects(token, 'invalid_claim', {}, strict);
  });

  test('claims of the wrong type', async () => {
    const exp = now() + 60;

    await rejects(forge({ alg: 'HS256' }, { exp: String(exp) }), 'invalid_claim');
    await rejects(forge({ alg: 'HS256' }, { exp, iss: 1 }), 'invalid_claim');
    await rejects(forge({ alg: 'HS256' }, { exp, aud: [1] }), 'invalid_claim');
  });
});
