import type { Jwk, JwtAlgorithm } from '../interfaces/jwt-key.interface';
import { KID, MIN_RSA_BITS } from '../jwt.constants';
import type { ResolvedKey } from './import-jwt-key.util';
import { publicJwk } from './public-jwk.util';
import { specOf } from './spec-of.util';

const EC_ALGORITHMS: Record<string, JwtAlgorithm> = {
  'P-256': 'ES256',
  'P-384': 'ES384',
  'P-521': 'ES512',
};

/**
 * The verification keys one entry of a remote key set yields: one per algorithm it may be
 * used with (its `alg`, else what its type and curve allow). Entries that can't be trusted or
 * used are skipped, not errors: symmetric keys (a shared secret has no business in a public
 * set, and accepting one would let anyone sign), entries holding private members, keys for
 * encryption only, and key types or curves this service doesn't verify.
 * @internal
 */
export async function importRemoteJwk(
  entry: unknown,
  rsaAlgorithms: readonly JwtAlgorithm[],
  issuer?: string,
): Promise<ResolvedKey[]> {
  if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return [];

  const jwk = entry as Jwk & { kid?: unknown };

  if (jwk.kty === 'oct' || jwk.d !== undefined) return [];

  if (jwk.use !== undefined && jwk.use !== 'sig') return [];

  if (Array.isArray(jwk.key_ops) && !jwk.key_ops.includes('verify')) return [];

  const kid = typeof jwk.kid === 'string' && KID.test(jwk.kid) ? jwk.kid : undefined;

  if (jwk.kid !== undefined && kid === undefined) return [];

  const keys: ResolvedKey[] = [];
  const pub = publicJwk(jwk);

  if (!pub) return keys;

  for (const alg of algorithmsFor(jwk, rsaAlgorithms)) {
    const spec = specOf(alg);

    if (!spec || spec.kty !== jwk.kty || (spec.crv !== undefined && spec.crv !== jwk.crv)) continue;

    try {
      const verifier = await crypto.subtle.importKey('jwk', pub, spec.importParams, false, [
        'verify',
      ]);
      const bits = (verifier.algorithm as { modulusLength?: number }).modulusLength;

      if (spec.kty === 'RSA' && (bits ?? 0) < MIN_RSA_BITS) continue;

      keys.push({ kid, alg, spec, verifier, issuer });
    } catch {
      // A malformed entry: the rest of the set still counts.
    }
  }

  return keys;
}

function algorithmsFor(jwk: Jwk, rsaAlgorithms: readonly JwtAlgorithm[]): JwtAlgorithm[] {
  if (jwk.alg !== undefined) return specOf(jwk.alg) ? [jwk.alg as JwtAlgorithm] : [];

  if (jwk.kty === 'EC') {
    const alg = EC_ALGORITHMS[jwk.crv ?? ''];

    return alg ? [alg] : [];
  }

  // Keys are matched to tokens by algorithm spec, so this also verifies `alg: Ed25519` tokens.
  if (jwk.kty === 'OKP') return jwk.crv === 'Ed25519' ? ['EdDSA'] : [];

  return jwk.kty === 'RSA' ? [...rsaAlgorithms] : [];
}
