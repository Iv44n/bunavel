import { UnauthorizedException } from '@bunavel/http';
import { bearerChallenge } from './utils/bearer-challenge.util';

/**
 * Why a token was refused:
 * - `malformed`: not a compact JWS (three base64url segments of JSON), or a header field of
 *   the wrong type.
 * - `too_large`: longer than `maxTokenLength`.
 * - `unsupported_algorithm`: `alg` is `none` or unknown, or the header lists `crit` extensions.
 * - `algorithm_not_allowed`: a supported algorithm this verify() call or the key doesn't allow.
 * - `unknown_key`: no key with this `kid` (and algorithm), locally or in the remote key sets.
 * - `invalid_signature`: the signature doesn't match.
 * - `expired`, `not_yet_valid`: `exp` or `nbf` (or `maxAge`) say not now.
 * - `invalid_claim`: `iss`, `aud`, `sub`, `jti`, `typ` or `iat` isn't what was asked for, or a
 *   required claim is missing.
 * - `invalid_payload`: the payload isn't a JSON object, or the schema rejected it.
 */
export type JwtErrorCode =
  | 'malformed'
  | 'too_large'
  | 'unsupported_algorithm'
  | 'algorithm_not_allowed'
  | 'unknown_key'
  | 'invalid_signature'
  | 'expired'
  | 'not_yet_valid'
  | 'invalid_claim'
  | 'invalid_payload';

/**
 * A refused token. A 401 when it reaches the client, with
 * `WWW-Authenticate: Bearer error="invalid_token", error_description="..."` (RFC 6750).
 * The description says what failed, never what the token held.
 */
export class JwtError extends UnauthorizedException {
  override readonly name = 'JwtError';

  constructor(
    readonly code: JwtErrorCode,
    readonly description: string,
    options?: { realm?: string; cause?: unknown },
  ) {
    super(
      { message: description, error: 'invalid_token' },
      {
        headers: {
          'WWW-Authenticate': bearerChallenge(options?.realm, 'invalid_token', description),
        },
        cause: options?.cause,
      },
    );
  }
}

/** A remote key set couldn't be fetched or read. Not the token's fault, so not a 401. */
export class JwksError extends Error {
  override readonly name = 'JwksError';

  constructor(message: string, options?: ErrorOptions) {
    super(`JWKS: ${message}`, options);
  }
}
