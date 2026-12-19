import type { webcrypto } from 'node:crypto';
import type { JwtDuration } from './jwt-options.interface';

/** A JSON Web Key (RFC 7517): WebCrypto's members plus the key id. */
export type Jwk = webcrypto.JsonWebKey & { kid?: string };

/**
 * The JWS algorithms JwtService signs and verifies. `none` is not one of them and never will be.
 * `EdDSA` (RFC 8037) and `Ed25519` (RFC 9864) both mean Ed25519 signatures.
 */
export type JwtAlgorithm =
  | 'HS256'
  | 'HS384'
  | 'HS512'
  | 'RS256'
  | 'RS384'
  | 'RS512'
  | 'PS256'
  | 'PS384'
  | 'PS512'
  | 'ES256'
  | 'ES384'
  | 'ES512'
  | 'EdDSA'
  | 'Ed25519';

/**
 * A key in one of the forms it usually comes in:
 * - HMAC (`HS*`): the secret as text (its UTF-8 bytes) or bytes, an `oct` JWK, or a CryptoKey.
 *   At least as long as the hash (32 bytes for HS256, 48 for HS384, 64 for HS512).
 * - Everything else: a PEM (`-----BEGIN PRIVATE KEY-----` PKCS#8 or `-----BEGIN PUBLIC KEY-----`
 *   SPKI), a JWK (private when it has `d`), a CryptoKey or a CryptoKeyPair.
 */
export type JwtKeyMaterial = string | Uint8Array | Jwk | CryptoKey | CryptoKeyPair;

/** A key and the one algorithm it may be used with. */
export interface JwtKey {
  /**
   * The key id: written into the header of tokens it signs and matched against the header of
   * tokens being verified, so old keys keep verifying after rotation. Default for asymmetric
   * keys: the RFC 7638 thumbprint of the public key. HMAC keys get none unless given one.
   */
  kid?: string;
  /** Pinned: a token signed with any other algorithm never verifies against this key. */
  alg: JwtAlgorithm;
  key: JwtKeyMaterial;
  /**
   * The public key, when `key` is a private CryptoKey that can't be exported (its public half
   * can't be derived then). Only needed for verifying and for the JWKS.
   */
  publicKey?: string | Jwk | CryptoKey;
  /** Whether jwks() lists this key's public half. Default: true (HMAC keys are never listed). */
  publish?: boolean;
}

/** A JSON Web Key Set (RFC 7517 section 5). */
export interface Jwks {
  keys: Jwk[];
}

/** Where to fetch a JSON Web Key Set and how to cache it. */
export interface RemoteJwksOptions {
  /** An `https:` URL (`http:` is only accepted for localhost). */
  url: string | URL;
  /**
   * The issuer this set belongs to: its keys then only verify tokens whose `iss` is exactly
   * this, so one provider's keys can't vouch for tokens claiming to come from another.
   */
  issuer?: string;
  /** How long a fetched set is used as is. Default: '10m'. */
  cacheMaxAge?: JwtDuration;
  /**
   * How long past its fetch a set may still verify while a background refetch runs. Past
   * this, verify() waits for the refetch. If that fetch fails the cached keys are kept (the
   * provider is unreachable); once the provider answers with a set, only that set counts.
   * At least `cacheMaxAge`. Default: twice `cacheMaxAge`.
   */
  staleMaxAge?: JwtDuration;
  /**
   * How long the cached keys survive failed refreshes (no connection, a timeout, a 5xx or 429,
   * a bad body), counted from the last successful fetch. Past it, verifying throws a JwksError
   * (a 500) until a fetch succeeds. `Infinity` keeps the keys for as long as the provider is
   * unreachable. At least `staleMaxAge`. Default: '24h', or `staleMaxAge` when that is longer.
   * A 404 or 410 drops the keys at once (the next lookup refetches without waiting for the
   * cooldown).
   */
  maxStaleOnError?: JwtDuration;
  /**
   * The least time between two fetches: an unknown `kid` refetches the set at most this often,
   * so tokens with made-up key ids can't flood the issuer. Default: '30s'.
   */
  cooldown?: JwtDuration;
  /** How long a fetch may take. Default: '5s'. */
  timeout?: JwtDuration;
  /** The largest response accepted, in bytes (a positive integer). Default: 256 KiB. */
  maxBytes?: number;
  /**
   * The algorithms an RSA key without an `alg` member may be used with. EC and OKP keys follow
   * from their curve. Default: `['RS256']`.
   */
  rsaAlgorithms?: readonly JwtAlgorithm[];
  /** Extra request headers (e.g. an API key the issuer asks for). */
  headers?: Record<string, string>;
  /** Replaces the global fetch, e.g. in tests. */
  fetch?: (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
}
