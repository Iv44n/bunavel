import type { Jwk } from '../interfaces/jwt-key.interface';

/** Whether a value looks like a JWK (an object with a string `kty`). @internal */
export function isJwk(value: unknown): value is Jwk {
  return typeof value === 'object' && value !== null && typeof (value as Jwk).kty === 'string';
}
