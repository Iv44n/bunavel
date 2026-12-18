import { type Attributes, isSecretKey, redactText } from '@bunavel/core/internal';
import { ALWAYS_REDACTED_HEADERS, MAX_CAPTURED_HEADER } from '../telemetry.constants';

const REDACTED = '[redacted]';
const ALWAYS_REDACTED = new Set(ALWAYS_REDACTED_HEADERS);

/**
 * Endings that make a dash-separated part of a header name a secret, whatever its case
 * (`x-apikey`, `X-SecretKey`, `x-csrftoken`, `X-UserPass`, `X-AuthCookie`, `X-MyCredentials`).
 */
const SECRET_ENDINGS = [
  'key',
  'pass',
  'pwd',
  'passwd',
  'password',
  'secret',
  'token',
  'auth',
  'cookie',
  'session',
  'credential',
  'credentials',
  'signature',
];

/** Common headers whose names end like a secret but carry none. */
const NOT_SECRET = new Set(['idempotency-key', 'sec-websocket-key', 'x-request-id']);

/**
 * Whether a header's value is always `[redacted]` on a span, decided once per listed name at
 * boot, on the name as written (so `X-SecretKey`'s camelCase counts): a credential header
 * (`ALWAYS_REDACTED_HEADERS`); a name, or a dash-separated part of it, the shared matcher
 * reads as a secret; or a part ending in `key`, `pass`, `pwd`, `passwd`, `password`, `secret`,
 * `token`, `auth`, `cookie`, `session`, `credential(s)` or `signature`, any case. Except
 * `Idempotency-Key`, `Sec-WebSocket-Key` and `X-Request-Id`.
 */
export function isSecretHeader(name: string): boolean {
  const lower = name.toLowerCase();

  if (ALWAYS_REDACTED.has(lower)) return true;

  if (NOT_SECRET.has(lower)) return false;

  if (isSecretKey(name)) return true;

  return name.split('-').some((part) => {
    if (part === '') return false;

    const p = part.toLowerCase();

    return isSecretKey(part) || SECRET_ENDINGS.some((word) => p.endsWith(word));
  });
}

/** A header's value as captured: `[redacted]` for a secret header, else scrubbed and cut. */
function headerValue(value: string, secret: boolean): string {
  if (secret) return REDACTED;

  const clean = redactText(value, MAX_CAPTURED_HEADER * 2, Infinity, 'credentials');

  return clean.length > MAX_CAPTURED_HEADER ? `${clean.slice(0, MAX_CAPTURED_HEADER)}…` : clean;
}

/**
 * The listed headers of `headers` as `<prefix>.<name>` attributes
 * (`http.request.header.x-tenant`): lowercased names, each a string array (one item per cookie
 * for Set-Cookie). Headers not sent are left out; `secret` names are `[redacted]`.
 */
export function headerAttributes(
  headers: Headers,
  names: readonly string[],
  secret: ReadonlySet<string>,
  prefix: 'http.request.header' | 'http.response.header',
): Attributes {
  const out: Attributes = {};

  for (const name of names) {
    // One item per value for Set-Cookie; other repeated headers arrive joined with `, `.
    const values = name === 'set-cookie' ? headers.getSetCookie() : [headers.get(name)];
    const sent = values.filter((v): v is string => v !== null);

    if (sent.length > 0)
      out[`${prefix}.${name}`] = sent.map((v) => headerValue(v, secret.has(name)));
  }

  return out;
}

/**
 * Request and response header attributes within `room` attributes: half each, the half one
 * side doesn't use going to the other, so many request headers can't push out every
 * response header. Headers past the room are left out (the first listed kept).
 */
export function budgetHeaders(request: Attributes, response: Attributes, room: number): Attributes {
  const req = Object.entries(request);
  const res = Object.entries(response);
  const space = Math.max(room, 0);
  const reqTake = Math.min(req.length, Math.max(Math.floor(space / 2), space - res.length));
  const resTake = Math.max(0, Math.min(res.length, space - reqTake));

  return Object.fromEntries([...req.slice(0, reqTake), ...res.slice(0, resTake)]);
}
