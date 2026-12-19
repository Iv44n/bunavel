import type { Jwk } from '../interfaces/jwt-key.interface';

/** Public members per key type: everything else (private parts, alg, key_ops, ext) is dropped. */
const PUBLIC: Record<string, readonly (keyof Jwk)[]> = {
  RSA: ['kty', 'n', 'e'],
  EC: ['kty', 'crv', 'x', 'y'],
  OKP: ['kty', 'crv', 'x'],
};

/** Only the public half of an RSA, EC or OKP JWK; undefined for other key types. @internal */
export function publicJwk(jwk: Jwk): Jwk | undefined {
  const members = PUBLIC[jwk.kty ?? ''];

  if (!members) return undefined;

  const out: Record<string, unknown> = {};

  for (const m of members) if (jwk[m] !== undefined) out[m as string] = jwk[m];

  return out as Jwk;
}
