import { concat, hmac, toBase64, utf8 } from '../utils/bytes';

/**
 * Standard Webhooks `v1` signing: `v1,` + base64(HMAC-SHA256(key, "id.timestamp.body")),
 * over the body bytes as sent. Several keys give several space-separated signatures (a
 * rotation overlap); a receiver accepts the request if any one matches.
 *
 * `timestamp` is integer seconds since the epoch.
 */
export function signStandard(
  keys: readonly Uint8Array[],
  id: string,
  timestamp: number,
  body: string | Uint8Array,
): string {
  if (keys.length === 0) throw new TypeError('signStandard needs at least one key');

  const content = signedContent(id, timestamp, body);

  return keys.map((key) => `v1,${toBase64(hmac('sha256', key, content))}`).join(' ');
}

/** The bytes a `v1` signature covers. */
export function signedContent(
  id: string,
  timestamp: number,
  body: string | Uint8Array,
): Uint8Array {
  if (id.includes('.')) throw new TypeError('a Standard Webhooks id may not contain "."');

  if (!Number.isSafeInteger(timestamp)) throw new TypeError('timestamp must be integer seconds');

  return concat(utf8(`${id}.${timestamp}.`), typeof body === 'string' ? utf8(body) : body);
}

/** The headers of a signed request. */
export function standardHeaders(
  keys: readonly Uint8Array[],
  id: string,
  timestamp: number,
  body: string | Uint8Array,
): { 'webhook-id': string; 'webhook-timestamp': string; 'webhook-signature': string } {
  return {
    'webhook-id': id,
    'webhook-timestamp': String(timestamp),
    'webhook-signature': signStandard(keys, id, timestamp, body),
  };
}
