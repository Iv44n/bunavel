import type { StandardSchemaV1 } from '@bunavel/core';
import type { RequestContext, User } from '@bunavel/http';
import type { Awaitable } from '../auth.types';
import type { JwtAlgorithm, JwtKey, RemoteJwksOptions } from './jwt-key.interface';

/** A number of seconds, or a string such as `'30s'`, `'15m'`, `'12h'` or `'7d'`. */
export type JwtDuration = number | string;

/** The registered claims of RFC 7519 section 4.1, plus any others. */
export interface JwtPayload {
  iss?: string;
  sub?: string;
  aud?: string | string[];
  /** Seconds since the epoch. */
  exp?: number;
  nbf?: number;
  iat?: number;
  jti?: string;
  [claim: string]: unknown;
}

/** The protected header of a JWS. */
export interface JwtHeader {
  alg: JwtAlgorithm;
  typ?: string;
  kid?: string;
  cty?: string;
  [parameter: string]: unknown;
}

/** Defaults shared by sign() and verify(), set once on the service. */
export interface JwtOptions {
  /**
   * Local keys: secrets, private keys (which sign and verify) and public keys (which only
   * verify). Several may share an algorithm; `kid` tells them apart.
   */
  keys?: readonly JwtKey[];
  /** The kid of the key sign() uses. Default: the first key that can sign. */
  signingKey?: string;
  /** Remote key sets to verify against (an identity provider's `jwks_uri`). */
  jwks?: string | URL | RemoteJwksOptions | readonly (string | URL | RemoteJwksOptions)[];
  /** `iss` written by sign() and required by verify(). */
  issuer?: string;
  /** `aud` written by sign() and required (one of them) by verify(). */
  audience?: string | readonly string[];
  /** Lifetime of signed tokens. Default: '15m'. `null` signs tokens without `exp`. */
  expiresIn?: JwtDuration | null;
  /** Leeway for exp, nbf and iat against this server's clock. Default: 0. */
  clockTolerance?: JwtDuration;
  /** The longest token verify() reads, in characters. Default: 8192. */
  maxTokenLength?: number;
  /** Serve jwks() at this path (e.g. '/.well-known/jwks.json') when the module is imported. */
  jwksPath?: string;
}

export interface JwtSignOptions {
  /** Default: the service's `expiresIn`. `null` leaves `exp` out. */
  expiresIn?: JwtDuration | null;
  /** Not valid until this long after now. */
  notBefore?: JwtDuration;
  issuer?: string;
  audience?: string | readonly string[];
  subject?: string;
  /** The token id; `true` generates a random UUID. */
  jwtId?: string | true;
  /** Sign with this key instead of the default one. */
  kid?: string;
  /** The header's `typ`. Default: 'JWT'. e.g. 'at+jwt' for RFC 9068 access tokens. */
  typ?: string;
  /** Whether to write `iat`. Default: true. */
  issuedAt?: boolean;
}

export interface JwtVerifyOptions<T = JwtPayload> {
  /** Narrow the accepted algorithms further (every key is already pinned to its own). */
  algorithms?: readonly JwtAlgorithm[];
  /** Accepted issuers. Default: the service's `issuer`. */
  issuer?: string | readonly string[];
  /** Accepted audiences: the token must name one. Default: the service's `audience`. */
  audience?: string | readonly string[];
  subject?: string;
  jwtId?: string;
  /** The header's `typ` must be this (compared case-insensitively, `application/` optional). */
  typ?: string;
  /**
   * Reject tokens issued longer ago than this (needs `iat`). Only then is `iat` held against
   * the clock: a token whose `iat` is ahead of now by more than the clock tolerance is refused.
   */
  maxAge?: JwtDuration;
  /** Claims that must be present, e.g. `['sub', 'jti']` (`exp` already is, see allowNoExpiry). */
  requiredClaims?: readonly string[];
  /** Accept tokens without `exp`. Default: false: a token that never expires is refused. */
  allowNoExpiry?: boolean;
  clockTolerance?: JwtDuration;
  /** "Now", for tests. Must be a valid Date. */
  currentDate?: Date;
  /** Validates (and may transform) the payload; its output is what verify() returns. */
  schema?: StandardSchemaV1<unknown, T>;
}

/** A verified token: the header and the payload. */
export interface VerifiedJwt<T = JwtPayload> {
  header: JwtHeader;
  payload: T;
}

export interface JwtAuthenticatorOptions<T = JwtPayload> {
  /** Also read the token from this cookie when there's no `Authorization: Bearer` header. */
  cookie?: string;
  /**
   * Also read the token from this query parameter (e.g. `'access_token'`), only where the
   * framework serves a WebSocket upgrade (a gateway's upgrade and messages, graphql-ws
   * operations): browsers can't set headers on a WebSocket. URLs end up in logs, so prefer a
   * cookie, or graphql-ws `connectionParams`, where you can.
   */
  query?: string;
  /** Options for every verify() (the service's defaults apply underneath). */
  verify?: JwtVerifyOptions<T>;
  /**
   * The user for a verified payload; null makes the request anonymous. Default: the payload
   * with `id` set to `sub`. `ctx` is the guard's context on any transport: read it with
   * readHeader() and readCookie() (a microservice message has no `headers` or `cookies`).
   */
  toUser?(payload: T, ctx: RequestContext): Awaitable<User | null | undefined>;
  /** The `realm` in the `WWW-Authenticate` challenge. */
  realm?: string;
}
