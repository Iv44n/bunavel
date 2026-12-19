import type { JwtPayload } from '../interfaces/jwt-options.interface';
import { JwtError } from '../jwt.error';

/** verify()'s claim rules, resolved. @internal */
export interface ClaimRules {
  issuer?: readonly string[];
  audience?: readonly string[];
  subject?: string;
  jwtId?: string;
  /** Seconds. */
  maxAge?: number;
  /** Seconds. */
  tolerance: number;
  required: readonly string[];
  allowNoExpiry: boolean;
  /** Seconds since the epoch. */
  now: number;
}

const NUMERIC = ['exp', 'nbf', 'iat'] as const;
const STRINGS = ['iss', 'sub', 'jti'] as const;

/** RFC 7519 section 4.1's checks on a verified payload. Throws JwtError. @internal */
export function checkClaims(payload: JwtPayload, rules: ClaimRules): void {
  for (const name of NUMERIC)
    if (payload[name] !== undefined && !Number.isFinite(payload[name]))
      throw invalid(`The ${name} claim is not a number`);

  for (const name of STRINGS)
    if (payload[name] !== undefined && typeof payload[name] !== 'string')
      throw invalid(`The ${name} claim is not a string`);

  const aud = payload.aud;
  const audiences = aud === undefined ? [] : Array.isArray(aud) ? aud : [aud];

  if (audiences.some((a) => typeof a !== 'string'))
    throw invalid('The aud claim is not a string or an array of strings');

  for (const name of rules.required)
    if (payload[name] === undefined) throw invalid(`The ${name} claim is missing`);

  const { now, tolerance } = rules;

  if (payload.exp === undefined) {
    if (!rules.allowNoExpiry) throw invalid('The exp claim is missing');
  } else if (now >= payload.exp + tolerance) throw new JwtError('expired', 'The token has expired');

  if (payload.nbf !== undefined && now + tolerance < payload.nbf)
    throw new JwtError('not_yet_valid', 'The token is not valid yet');

  // iat is only held against the clock when maxAge asks for a recent token: a token minted a
  // moment "ahead" by a skewed clock is otherwise fine (exp and nbf bound its validity).
  if (rules.maxAge !== undefined) {
    if (payload.iat === undefined) throw invalid('The iat claim is missing');

    if (payload.iat > now + tolerance) throw invalid('The token was issued in the future');

    if (now - payload.iat > rules.maxAge + tolerance)
      throw new JwtError('expired', 'The token is too old');
  }

  if (rules.issuer && (payload.iss === undefined || !rules.issuer.includes(payload.iss)))
    throw invalid('The token issuer is not accepted');

  if (rules.audience && !audiences.some((a) => rules.audience!.includes(a)))
    throw invalid('The token audience is not accepted');

  if (rules.subject !== undefined && payload.sub !== rules.subject)
    throw invalid('The token subject is not accepted');

  if (rules.jwtId !== undefined && payload.jti !== rules.jwtId)
    throw invalid('The token id is not accepted');
}

const invalid = (description: string) => new JwtError('invalid_claim', description);
