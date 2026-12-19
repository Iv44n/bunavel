import type { StandardSchemaV1 } from '@bunavel/core';
import type { Jwks } from './interfaces/jwt-key.interface';
import type {
  JwtHeader,
  JwtOptions,
  JwtPayload,
  JwtSignOptions,
  JwtVerifyOptions,
  VerifiedJwt,
} from './interfaces/jwt-options.interface';
import { DEFAULT_EXPIRES_IN, DEFAULT_MAX_TOKEN_LENGTH } from './jwt.constants';
import { JwtError } from './jwt.error';
import { JwtKeySources } from './jwt-key-sources';
import { JwtKeyring } from './jwt-keyring';
import { decodeBase64Url, encodeBase64Url } from './utils/base64url.util';
import { buildClaims } from './utils/build-claims.util';
import { checkClaims } from './utils/check-claims.util';
import { parseCompactJws } from './utils/parse-compact-jws.util';
import { parseJsonObject } from './utils/parse-json-object.util';
import { specOf } from './utils/spec-of.util';
import { toSeconds } from './utils/to-seconds.util';
import { toStringList } from './utils/to-string-list.util';
import { verifySignature } from './utils/verify-signature.util';

/**
 * Signs and verifies JSON Web Tokens (compact JWS, RFC 7515 and RFC 7519) with WebCrypto.
 * Inject it (see JwtModule) or construct one: `new JwtService({ keys: [...] })`.
 *
 *   const token = await jwt.sign({ sub: user.id, roles: user.roles });
 *   const claims = await jwt.verify<{ sub: string; roles: string[] }>(token);
 *
 * Every key is pinned to one algorithm, `alg: none` and `crit` extensions are refused, HMAC
 * signatures are compared in constant time, and tokens over `maxTokenLength` aren't parsed.
 */
export class JwtService {
  private readonly keyring: JwtKeyring;
  private readonly sources: JwtKeySources;
  private readonly maxTokenLength: number;
  private readonly clockTolerance: number;
  private readonly expiresIn: JwtOptions['expiresIn'];

  constructor(private readonly options: JwtOptions = {}) {
    this.keyring = new JwtKeyring(options.keys ?? [], options.signingKey);
    this.sources = new JwtKeySources(this.keyring, options.jwks);

    if (this.sources.size === 0) throw new TypeError('JWT: give keys, jwks, or both');

    this.maxTokenLength = options.maxTokenLength ?? DEFAULT_MAX_TOKEN_LENGTH;

    if (!Number.isSafeInteger(this.maxTokenLength) || this.maxTokenLength < 1)
      throw new RangeError('JWT: maxTokenLength must be a positive integer');

    this.clockTolerance = toSeconds(options.clockTolerance ?? 0, 'clockTolerance');
    this.expiresIn = options.expiresIn === undefined ? DEFAULT_EXPIRES_IN : options.expiresIn;

    if (this.expiresIn !== null) toSeconds(this.expiresIn, 'expiresIn');

    if (options.issuer !== undefined && typeof options.issuer !== 'string')
      throw new TypeError('JWT: issuer must be a non-empty string');

    toStringList(options.issuer, 'issuer');
    toStringList(options.audience, 'audience');
  }

  /** The path JwtModule serves jwks() at, if any. */
  get jwksPath(): string | undefined {
    return this.options.jwksPath;
  }

  /** Import every configured key now, so a bad one fails at boot rather than on first use. */
  async ready(): Promise<void> {
    await this.keyring.keys();
  }

  /** A signed token for `payload`; registered claims come from `options` and the service's defaults. */
  async sign(payload: object = {}, options: JwtSignOptions = {}): Promise<string> {
    const key = await this.keyring.signer(options.kid);
    const now = Math.floor(Date.now() / 1000);
    const claims = buildClaims(
      payload,
      options,
      { issuer: this.options.issuer, audience: this.options.audience, expiresIn: this.expiresIn },
      now,
    );
    const header: JwtHeader = { alg: key.alg, typ: options.typ ?? 'JWT' };

    if (key.kid !== undefined) header.kid = key.kid;

    const input = `${encodeBase64Url(JSON.stringify(header))}.${encodeBase64Url(JSON.stringify(claims))}`;
    const signature = await crypto.subtle.sign(
      key.spec.signParams,
      key.signer,
      new TextEncoder().encode(input),
    );

    return `${input}.${encodeBase64Url(new Uint8Array(signature))}`;
  }

  /**
   * The verified payload, or a JwtError (a 401 with `WWW-Authenticate: Bearer
   * error="invalid_token"`) saying why not. Without a schema, `T` is the caller's word for it.
   */
  async verify<T = JwtPayload>(token: string, options: JwtVerifyOptions<T> = {}): Promise<T> {
    return (await this.verifyComplete(token, options)).payload;
  }

  /** verify(), with the header too. */
  async verifyComplete<T = JwtPayload>(
    token: string,
    options: JwtVerifyOptions<T> = {},
  ): Promise<VerifiedJwt<T>> {
    const jws = parseCompactJws(token, this.maxTokenLength);
    const { header, spec } = jws;

    // EdDSA and Ed25519 name the same algorithm (one spec): either allows both.
    if (options.algorithms && !options.algorithms.some((a) => specOf(a) === spec))
      throw new JwtError('algorithm_not_allowed', 'The token algorithm is not allowed');

    if (options.typ !== undefined && normalizeTyp(header.typ) !== normalizeTyp(options.typ))
      throw new JwtError('invalid_claim', 'The token type is not accepted');

    const now = Math.floor(currentTime(options.currentDate) / 1000);
    const issuer = toStringList(options.issuer ?? this.options.issuer, 'issuer');
    const audience = toStringList(options.audience ?? this.options.audience, 'audience');
    let payload: JwtPayload | undefined;

    // The payload is only read once a signature verified, and then only once.
    const readPayload = (): JwtPayload => {
      payload ??= parseJsonObject(decodeBase64Url(jws.payloadSegment)!);

      if (!payload) throw new JwtError('invalid_payload', 'The token payload is not a JSON object');

      return payload;
    };

    await this.sources.find(header.kid, spec, async (key) => {
      if (!(await verifySignature(key, jws.signingInput, jws.signature)))
        return 'invalid_signature';

      // A key from a key set bound to an issuer only vouches for that issuer's tokens; another
      // set may hold a key under the same kid that does.
      return key.issuer !== undefined && readPayload().iss !== key.issuer
        ? 'wrong_issuer'
        : 'accepted';
    });

    const claims = readPayload();

    checkClaims(claims, {
      issuer,
      audience,
      subject: options.subject,
      jwtId: options.jwtId,
      maxAge: options.maxAge === undefined ? undefined : toSeconds(options.maxAge, 'maxAge'),
      tolerance:
        options.clockTolerance === undefined
          ? this.clockTolerance
          : toSeconds(options.clockTolerance, 'clockTolerance'),
      required: options.requiredClaims ?? [],
      allowNoExpiry: options.allowNoExpiry === true,
      now,
    });

    if (!options.schema) return { header, payload: claims as T };

    return { header, payload: await validate(options.schema, claims) };
  }

  /** This service's public keys as a JSON Web Key Set (secrets and `publish: false` keys left out). */
  jwks(): Promise<Jwks> {
    return this.keyring.jwks();
  }
}

/** "Now" in ms: `currentDate` when given (it must be a valid Date), else the clock. */
function currentTime(date: Date | undefined): number {
  if (date === undefined) return Date.now();

  const ms = date instanceof Date ? date.getTime() : Number.NaN;

  // An invalid date would make every exp/nbf comparison false, switching the checks off.
  if (!Number.isFinite(ms)) throw new RangeError('JWT: currentDate must be a valid Date');

  return ms;
}

async function validate<T>(schema: StandardSchemaV1<unknown, T>, payload: JwtPayload): Promise<T> {
  const result = await schema['~standard'].validate(payload);

  if (result.issues)
    throw new JwtError('invalid_payload', 'The token payload failed validation', {
      cause: result.issues,
    });

  return result.value;
}

/** RFC 7515 section 4.1.9: `typ` compares case-insensitively, `application/` optional. */
function normalizeTyp(typ: string | undefined): string | undefined {
  const lower = typ?.toLowerCase();

  return lower?.startsWith('application/') ? lower.slice('application/'.length) : lower;
}
