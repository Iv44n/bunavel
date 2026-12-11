import { fromBase64, toBase64 } from '../utils/bytes';

export const SECRET_PREFIX = 'whsec_';

/** Standard Webhooks bounds on a symmetric secret: 24 to 64 random bytes. */
const MIN_BYTES = 24;
const MAX_BYTES = 64;

/** A fresh Standard Webhooks secret: `whsec_` + base64 of 32 random bytes. */
export function generateSecret(): string {
  return SECRET_PREFIX + toBase64(crypto.getRandomValues(new Uint8Array(32)));
}

/**
 * The HMAC key of a `whsec_` secret: the base64 after the prefix, decoded. Surrounding
 * whitespace is ignored (a trailing newline from a file). The prefix is optional, as in the
 * reference libraries. Throws a TypeError for anything that isn't base64.
 */
export function secretKey(secret: string): Uint8Array {
  if (typeof secret !== 'string') throw new TypeError('a webhook secret must be a string');

  let s = secret.trim();

  if (s.startsWith(SECRET_PREFIX)) s = s.slice(SECRET_PREFIX.length);

  const key = s === '' ? undefined : fromBase64(s);

  if (!key || key.length === 0)
    throw new TypeError(`a webhook secret must be "${SECRET_PREFIX}" followed by base64`);

  return key;
}

/**
 * Check a secret supplied for an endpoint (24 to 64 bytes, as the spec requires of
 * senders) and return it normalized with the `whsec_` prefix.
 */
export function normalizeSecret(secret: string): string {
  const key = secretKey(secret);

  if (key.length < MIN_BYTES || key.length > MAX_BYTES)
    throw new TypeError(
      `a webhook secret must decode to ${MIN_BYTES} to ${MAX_BYTES} bytes, got ${key.length}`,
    );

  return SECRET_PREFIX + toBase64(key);
}
