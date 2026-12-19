import type { JwtHeader } from '../interfaces/jwt-options.interface';
import type { AlgorithmSpec } from '../jwt.constants';
import { JwtError } from '../jwt.error';
import { decodeBase64Url } from './base64url.util';
import { parseJsonObject } from './parse-json-object.util';
import { specOf } from './spec-of.util';

/** A compact JWS split and its header read; the payload stays encoded until it's verified. @internal */
export interface CompactJws {
  header: JwtHeader;
  spec: AlgorithmSpec;
  /** `<header>.<payload>` as ASCII: what the signature covers. */
  signingInput: Uint8Array<ArrayBuffer>;
  payloadSegment: string;
  signature: Uint8Array<ArrayBuffer>;
}

const encoder = new TextEncoder();

/** Check a token's shape and read its header. Throws JwtError. @internal */
export function parseCompactJws(token: unknown, maxLength: number): CompactJws {
  if (typeof token !== 'string' || token === '') throw malformed('The token is not a string');

  if (token.length > maxLength) throw new JwtError('too_large', 'The token is too long');

  const parts = token.split('.');

  if (parts.length === 5) throw malformed('Encrypted tokens (JWE) are not supported');

  if (parts.length !== 3) throw malformed('The token is not a compact JWS');

  const [headerSegment, payloadSegment, signatureSegment] = parts as [string, string, string];
  const headerBytes = decodeBase64Url(headerSegment);
  const signature = decodeBase64Url(signatureSegment);
  const header = headerBytes && parseJsonObject(headerBytes);

  if (!header || !signature || !decodeBase64Url(payloadSegment))
    throw malformed('The token is not a compact JWS');

  if (
    header.alg === 'none' ||
    (typeof header.alg === 'string' && header.alg.toLowerCase() === 'none')
  )
    throw new JwtError('unsupported_algorithm', 'Unsecured tokens (alg none) are refused');

  const spec = specOf(header.alg);

  if (!spec) throw new JwtError('unsupported_algorithm', 'The token algorithm is not supported');

  // RFC 7515 section 4.1.11: extensions this service doesn't understand must be refused, and
  // it understands none (b64: false, RFC 7797, among them).
  if (header.crit !== undefined)
    throw new JwtError('unsupported_algorithm', 'The token requires unsupported extensions (crit)');

  if (header.kid !== undefined && typeof header.kid !== 'string')
    throw malformed('The token kid is not a string');

  if (header.typ !== undefined && typeof header.typ !== 'string')
    throw malformed('The token typ is not a string');

  return {
    header: header as JwtHeader,
    spec,
    signingInput: encoder.encode(`${headerSegment}.${payloadSegment}`),
    payloadSegment,
    signature,
  };
}

const malformed = (description: string) => new JwtError('malformed', description);
