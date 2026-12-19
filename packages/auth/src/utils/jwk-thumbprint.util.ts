import type { Jwk } from '../interfaces/jwt-key.interface';
import { encodeBase64Url } from './base64url.util';

/** Per key type, the members a thumbprint covers, in lexicographic order (RFC 7638 section 3.2). */
const REQUIRED: Record<string, readonly (keyof Jwk)[]> = {
  RSA: ['e', 'kty', 'n'],
  EC: ['crv', 'kty', 'x', 'y'],
  OKP: ['crv', 'kty', 'x'],
  oct: ['k', 'kty'],
};

/** The RFC 7638 SHA-256 thumbprint of a JWK, base64url. @internal */
export async function jwkThumbprint(jwk: Jwk): Promise<string> {
  const members = REQUIRED[jwk.kty ?? ''];

  if (!members) throw new TypeError(`JWT: no thumbprint for a JWK of type ${String(jwk.kty)}`);

  // Built by hand so the order and the absence of whitespace are exactly the RFC's.
  const json = `{${members.map((m) => `${JSON.stringify(m)}:${JSON.stringify(jwk[m])}`).join(',')}}`;
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(json));

  return encodeBase64Url(new Uint8Array(digest));
}
