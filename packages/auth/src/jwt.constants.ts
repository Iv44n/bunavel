import type { webcrypto } from 'node:crypto';
import type { JwtAlgorithm } from './interfaces/jwt-key.interface';

/** How one JWS algorithm maps onto WebCrypto. @internal */
export interface AlgorithmSpec {
  kty: 'oct' | 'RSA' | 'EC' | 'OKP';
  /** For importKey(). */
  importParams:
    | webcrypto.HmacImportParams
    | webcrypto.RsaHashedImportParams
    | webcrypto.EcKeyImportParams
    | webcrypto.Algorithm;
  /** For sign() and verify(). */
  signParams: webcrypto.Algorithm | webcrypto.RsaPssParams | webcrypto.EcdsaParams;
  /** EC and OKP curves. */
  crv?: string;
  /** HMAC: the least secret length (RFC 7518 section 3.2: at least the hash's output). */
  minKeyBytes?: number;
  /** The exact signature length, where it's fixed (HMAC, ECDSA's r||s, Ed25519). */
  signatureBytes?: number;
}

const hmac = (bits: 256 | 384 | 512): AlgorithmSpec => ({
  kty: 'oct',
  importParams: { name: 'HMAC', hash: `SHA-${bits}` },
  signParams: { name: 'HMAC' },
  minKeyBytes: bits / 8,
  signatureBytes: bits / 8,
});

const rsa = (bits: 256 | 384 | 512): AlgorithmSpec => ({
  kty: 'RSA',
  importParams: { name: 'RSASSA-PKCS1-v1_5', hash: `SHA-${bits}` },
  signParams: { name: 'RSASSA-PKCS1-v1_5' },
});

// RFC 7518 section 3.5: the salt is as long as the hash.
const pss = (bits: 256 | 384 | 512): AlgorithmSpec => ({
  kty: 'RSA',
  importParams: { name: 'RSA-PSS', hash: `SHA-${bits}` },
  signParams: { name: 'RSA-PSS', saltLength: bits / 8 } as webcrypto.RsaPssParams,
});

const ec = (bits: 256 | 384 | 512, crv: string, size: number): AlgorithmSpec => ({
  kty: 'EC',
  crv,
  importParams: { name: 'ECDSA', namedCurve: crv },
  signParams: { name: 'ECDSA', hash: `SHA-${bits}` } as webcrypto.EcdsaParams,
  signatureBytes: size * 2,
});

const ed25519: AlgorithmSpec = {
  kty: 'OKP',
  crv: 'Ed25519',
  importParams: { name: 'Ed25519' },
  signParams: { name: 'Ed25519' },
  signatureBytes: 64,
};

/**
 * Every algorithm JwtService supports. Bun's WebCrypto handles all of these (the runtime
 * docs list SubtleCrypto as fully implemented, missing only Ed448 among signature schemes);
 * per-algorithm support isn't spelled out there, so each one is exercised in the tests.
 * @internal
 */
export const ALGORITHMS: Readonly<Record<JwtAlgorithm, AlgorithmSpec>> = {
  HS256: hmac(256),
  HS384: hmac(384),
  HS512: hmac(512),
  RS256: rsa(256),
  RS384: rsa(384),
  RS512: rsa(512),
  PS256: pss(256),
  PS384: pss(384),
  PS512: pss(512),
  ES256: ec(256, 'P-256', 32),
  ES384: ec(384, 'P-384', 48),
  ES512: ec(512, 'P-521', 66),
  EdDSA: ed25519,
  Ed25519: ed25519,
};

/** RFC 7518 sections 3.3 and 3.5: RSA keys of at least 2048 bits. */
export const MIN_RSA_BITS = 2048;
export const DEFAULT_MAX_TOKEN_LENGTH = 8192;
export const DEFAULT_EXPIRES_IN = '15m';
export const DEFAULT_JWKS_CACHE_MAX_AGE = '10m';
export const DEFAULT_JWKS_COOLDOWN = '30s';
export const DEFAULT_JWKS_TIMEOUT = '5s';
export const DEFAULT_JWKS_MAX_BYTES = 256 * 1024;
export const DEFAULT_JWKS_MAX_STALE_ON_ERROR = '24h';
/** A key set with more entries than this is refused rather than imported. */
export const MAX_JWKS_KEYS = 100;
/** The most signature checks one token may cost before it is refused. */
export const MAX_SIGNATURE_ATTEMPTS = 16;
/** Key ids: printable ASCII without quotes or backslashes, up to 256 characters. */
export const KID = /^[\x21\x23-\x5b\x5d-\x7e]{1,256}$/;
export const BASE64URL_SEGMENT = /^[A-Za-z0-9_-]*$/;
/** Where jwtAuthenticator() leaves why a presented token was refused, for AuthGuard's challenge. */
export const JWT_FAILURE = Symbol.for('bunavel:auth:jwt-failure');
