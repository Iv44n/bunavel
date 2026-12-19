import type { Jwk, JwtAlgorithm, JwtKey, JwtKeyMaterial } from '../interfaces/jwt-key.interface';
import { type AlgorithmSpec, KID, MIN_RSA_BITS } from '../jwt.constants';
import { decodeBase64Url } from './base64url.util';
import { importKeyPair } from './import-key-pair.util';
import { isJwk } from './is-jwk.util';
import { jwkThumbprint } from './jwk-thumbprint.util';
import { keyMatchesSpec } from './key-matches-spec.util';
import { publicJwk } from './public-jwk.util';
import { specOf } from './spec-of.util';

/** A key ready to sign and verify with, pinned to one algorithm. @internal */
export interface ResolvedKey {
  kid: string | undefined;
  alg: JwtAlgorithm;
  spec: AlgorithmSpec;
  /** The private key, or the HMAC key. */
  signer?: CryptoKey;
  /** The public key, or the HMAC key. */
  verifier: CryptoKey;
  /** The public JWK the key set lists (asymmetric keys whose public half is known). */
  jwk?: Jwk;
  /** A remote key set's issuer: the key only verifies tokens with this `iss`. */
  issuer?: string;
}

const encoder = new TextEncoder();
const subtle = crypto.subtle;
const KID_RULE = 'is not 1 to 256 printable characters (no quotes or backslashes)';

/** A configured key checked and imported (via WebCrypto only). Throws a TypeError naming `where`. @internal */
export async function importJwtKey(input: JwtKey, where: string): Promise<ResolvedKey> {
  const fail = (why: string): never => {
    throw new TypeError(`JWT: ${where} ${why}`);
  };

  if (typeof input !== 'object' || input === null) fail('must be { alg, key }');

  const spec = specOf(input.alg)!;

  if (!spec) fail(`has an unsupported alg ${JSON.stringify(input.alg)}`);

  if (input.kid !== undefined && (typeof input.kid !== 'string' || !KID.test(input.kid)))
    fail(`has a kid that ${KID_RULE}`);

  // A JWK's own kid names the key when the entry doesn't.
  const ownKid: unknown = isJwk(input.key) ? input.key.kid : undefined;

  if (ownKid !== undefined && (typeof ownKid !== 'string' || !KID.test(ownKid)))
    fail(`is a JWK whose kid ${KID_RULE}`);

  const named = input.kid ?? (ownKid as string | undefined);

  if (spec.kty === 'oct') {
    const key = await importSecret(input.key, input.alg, spec, fail);

    return { kid: named, alg: input.alg, spec, signer: key, verifier: key };
  }

  const parts = await importKeyPair(input.key, spec, fail);

  if (input.publicKey !== undefined) {
    const extra = await importKeyPair(input.publicKey, spec, fail);

    if (!extra.publicKey) fail('has a publicKey that is not a public key');

    parts.publicKey = extra.publicKey;
  }

  // An exportable private CryptoKey given alone: read its public half off it, once.
  if (!parts.publicKey && !parts.publicJwk && parts.privateKey?.extractable)
    parts.publicJwk = publicJwk(await subtle.exportKey('jwk', parts.privateKey));

  if (!parts.publicKey && parts.publicJwk)
    parts.publicKey = await subtle.importKey('jwk', parts.publicJwk, spec.importParams, true, [
      'verify',
    ]);

  if (!parts.publicKey)
    fail('is a private key that cannot be exported: pass its publicKey as well, to verify');

  const verifier = parts.publicKey!;
  const bits = (verifier.algorithm as { modulusLength?: number }).modulusLength;

  if (spec.kty === 'RSA' && (bits ?? 0) < MIN_RSA_BITS)
    fail(`is an RSA key of ${bits} bits; at least ${MIN_RSA_BITS} are required`);

  const exported = verifier.extractable ? await subtle.exportKey('jwk', verifier) : undefined;
  const jwk = exported && publicJwk(exported);
  const kid = named ?? (jwk ? await jwkThumbprint(jwk) : undefined);

  return { kid, alg: input.alg, spec, signer: parts.privateKey, verifier, jwk };
}

async function importSecret(
  material: JwtKeyMaterial,
  alg: JwtAlgorithm,
  spec: AlgorithmSpec,
  fail: (why: string) => never,
): Promise<CryptoKey> {
  const min = spec.minKeyBytes!;

  if (material instanceof CryptoKey) {
    if (material.type !== 'secret' || !keyMatchesSpec(material, spec))
      fail(`is a CryptoKey that is not an ${alg} key`);

    // HMAC tokens are verified by signing again and comparing in constant time.
    if (!material.usages.includes('sign')) fail("is a CryptoKey without the 'sign' usage");

    const bits = (material.algorithm as { length?: number }).length ?? 0;

    if (bits < min * 8) fail(`is ${bits / 8} bytes; ${alg} needs at least ${min}`);

    return material;
  }

  let bytes: Uint8Array<ArrayBuffer> | undefined;

  if (typeof material === 'string') {
    // A PEM here is the algorithm-confusion mistake: a public key, public to anyone, used as
    // a shared secret.
    if (material.trimStart().startsWith('-----BEGIN'))
      fail(`is a PEM key; ${alg} takes a shared secret, not a public or private key`);

    bytes = encoder.encode(material);
  } else if (material instanceof Uint8Array) bytes = new Uint8Array(material);
  else if (isJwk(material)) {
    if (material.kty !== 'oct' || typeof material.k !== 'string')
      fail(`must be an 'oct' JWK for ${alg}`);

    bytes = decodeBase64Url(material.k!);
  }

  if (!bytes) return fail(`must be a secret (string or bytes) for ${alg}`);

  if (bytes.byteLength < min)
    fail(`is ${bytes.byteLength} bytes; ${alg} needs at least ${min} (RFC 7518 section 3.2)`);

  return subtle.importKey('raw', bytes, spec.importParams, false, ['sign', 'verify']);
}
