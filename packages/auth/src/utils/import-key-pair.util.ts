import type { Jwk, JwtKeyMaterial } from '../interfaces/jwt-key.interface';
import type { AlgorithmSpec } from '../jwt.constants';
import { isJwk } from './is-jwk.util';
import { keyMatchesSpec } from './key-matches-spec.util';
import { publicJwk } from './public-jwk.util';
import { specOf } from './spec-of.util';

/**
 * What asymmetric key material yielded: a private key (imported non-extractable, so its
 * secret never leaves WebCrypto again), a public key, and the public JWK when it was derived
 * from private material at import.
 * @internal
 */
export interface KeyPairParts {
  privateKey?: CryptoKey;
  publicKey?: CryptoKey;
  publicJwk?: Jwk;
}

type Fail = (why: string) => never;

const subtle = crypto.subtle;

/** Asymmetric key material (PEM, JWK, CryptoKey or CryptoKeyPair) imported for `spec`. @internal */
export async function importKeyPair(
  material: JwtKeyMaterial,
  spec: AlgorithmSpec,
  fail: Fail,
): Promise<KeyPairParts> {
  if (material instanceof CryptoKey) return { [slot(material, spec, fail)]: material };

  if (isPair(material))
    return {
      [slot(material.privateKey, spec, fail)]: material.privateKey,
      [slot(material.publicKey, spec, fail)]: material.publicKey,
    };

  if (typeof material === 'string') return importPem(material, spec, fail);

  if (isJwk(material)) return importJwk(material, spec, fail);

  return fail(`must be a PEM, a JWK or a CryptoKey for ${spec.kty} keys`);
}

function slot(key: CryptoKey, spec: AlgorithmSpec, fail: Fail): 'privateKey' | 'publicKey' {
  if (key.type === 'secret' || !keyMatchesSpec(key, spec))
    fail(`is a CryptoKey for another algorithm (${key.algorithm.name})`);

  return key.type === 'private' ? 'privateKey' : 'publicKey';
}

async function importPem(pem: string, spec: AlgorithmSpec, fail: Fail): Promise<KeyPairParts> {
  const match = /^-----BEGIN ([A-Z ]+)-----\r?\n([\sA-Za-z0-9+/=]+?)-----END \1-----\s*$/.exec(
    pem.trim(),
  );

  if (!match) return fail('must be a PEM (-----BEGIN PRIVATE KEY----- or PUBLIC KEY)');

  const der = Buffer.from(match[2]!.replace(/\s+/g, ''), 'base64');
  const bytes = new Uint8Array(der.buffer.slice(der.byteOffset, der.byteOffset + der.byteLength));

  try {
    if (match[1] === 'PRIVATE KEY') {
      // An exportable copy lives only long enough to read the public half off it.
      const copy = await subtle.importKey('pkcs8', bytes, spec.importParams, true, ['sign']);
      const derived = publicJwk(await subtle.exportKey('jwk', copy));

      return {
        privateKey: await subtle.importKey('pkcs8', bytes, spec.importParams, false, ['sign']),
        publicJwk: derived,
      };
    }

    if (match[1] === 'PUBLIC KEY')
      return {
        publicKey: await subtle.importKey('spki', bytes, spec.importParams, true, ['verify']),
      };
  } catch (error) {
    return fail(`could not be imported as ${spec.kty} (${(error as Error).message})`);
  }

  return fail(
    `is a '${match[1]}' PEM; convert it to PKCS#8 or SPKI first (openssl pkcs8 -topk8 -nocrypt, or openssl pkey -pubout)`,
  );
}

async function importJwk(jwk: Jwk, spec: AlgorithmSpec, fail: Fail): Promise<KeyPairParts> {
  if (jwk.kty !== spec.kty || (spec.crv !== undefined && jwk.crv !== spec.crv))
    fail(
      `is a ${jwk.kty}${jwk.crv ? ` ${jwk.crv}` : ''} JWK, not ${spec.kty}${spec.crv ? ` ${spec.crv}` : ''}`,
    );

  // EdDSA and Ed25519 share one spec: either alg fits an Ed25519 key.
  if (jwk.alg !== undefined && specOf(jwk.alg) !== spec) fail(`is a JWK for ${jwk.alg}`);

  try {
    if (jwk.d !== undefined) {
      const { alg: _alg, key_ops: _ops, use: _use, ext: _ext, kid: _kid, ...rest } = jwk;

      return {
        privateKey: await subtle.importKey('jwk', rest, spec.importParams, false, ['sign']),
        publicJwk: publicJwk(jwk),
      };
    }

    return {
      publicKey: await subtle.importKey('jwk', publicJwk(jwk)!, spec.importParams, true, [
        'verify',
      ]),
    };
  } catch (error) {
    return fail(`could not be imported (${(error as Error).message})`);
  }
}

function isPair(value: unknown): value is CryptoKeyPair {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as CryptoKeyPair).privateKey instanceof CryptoKey &&
    (value as CryptoKeyPair).publicKey instanceof CryptoKey
  );
}
