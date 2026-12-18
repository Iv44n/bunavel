import { hkdfSync, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { trimChar } from '@bunavel/core/internal';
import { BASE64URL, HEX_KEY, KEY_ID, KEY_LENGTH } from '../encryption.constants';
import type {
  DeriveKeyOptions,
  EncryptionKey,
  KeyEncoding,
  KeyMaterial,
} from '../interfaces/encryption-options.interface';

/** A key ready to use. @internal */
export interface ParsedKey {
  id: string;
  bytes: Uint8Array;
}

const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
const encoder = new TextEncoder();
const EMPTY = new Uint8Array(0);

export const toBytes = (data: string | Uint8Array): Uint8Array =>
  typeof data === 'string' ? encoder.encode(data) : data;

function encode(bytes: Uint8Array, encoding: KeyEncoding): string {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString(encoding);
}

/** The 32 key bytes in `material`, or a clear error (never echoing the key). */
export function parseKeyMaterial(material: KeyMaterial, where = 'key'): Uint8Array {
  if (material instanceof Uint8Array) {
    if (material.byteLength !== KEY_LENGTH)
      throw new TypeError(
        `Encryption: ${where} must be ${KEY_LENGTH} bytes (got ${material.byteLength})`,
      );

    return new Uint8Array(material);
  }

  if (typeof material !== 'string')
    throw new TypeError(`Encryption: ${where} must be a string or a Uint8Array`);

  let text = material.trim();
  // A prefix names the one encoding to read; without one, 64 hex characters are hex.
  let allow: 'hex' | 'base64' | 'any' = 'any';

  if (text.startsWith('hex:')) [allow, text] = ['hex', text.slice(4)];
  else if (text.startsWith('base64:')) [allow, text] = ['base64', text.slice(7)];

  let bytes: Uint8Array | undefined;

  if (allow !== 'base64' && HEX_KEY.test(text)) bytes = Buffer.from(text, 'hex');
  else if (allow !== 'hex' && (BASE64.test(text) || BASE64URL.test(trimChar(text, '=', 'end'))))
    bytes = Buffer.from(trimChar(text, '=', 'end'), BASE64.test(text) ? 'base64' : 'base64url');

  if (!bytes || bytes.byteLength !== KEY_LENGTH)
    throw new TypeError(
      `Encryption: ${where} must be ${KEY_LENGTH} bytes, as base64, base64url or 64 hex characters (generateKey(), or openssl rand -base64 32)`,
    );

  return new Uint8Array(bytes);
}

/** A short, stable id for a key: the start of its SHA-256, which says nothing usable about it. */
export function keyFingerprint(bytes: Uint8Array): string {
  return new Bun.CryptoHasher('sha256').update(bytes).digest('base64url').slice(0, 8);
}

/** @internal An EncryptionKey (or bare material) checked and decoded. */
export function parseKey(input: KeyMaterial | EncryptionKey, where = 'key'): ParsedKey {
  const entry = typeof input === 'string' || input instanceof Uint8Array ? { key: input } : input;

  if (typeof entry !== 'object' || entry === null)
    throw new TypeError(`Encryption: ${where} must be a key or { id, key }`);

  const bytes = parseKeyMaterial(entry.key, where);
  const id = entry.id ?? keyFingerprint(bytes);

  if (typeof id !== 'string' || !KEY_ID.test(id))
    throw new TypeError(
      `Encryption: ${where}'s id must be 1 to 64 letters, digits, '_' or '-' (got ${JSON.stringify(id)})`,
    );

  return { id, bytes };
}

/**
 * A new random 256-bit key, as base64 (default), base64url or hex, for an env file:
 * `APP_KEY=$(bun -e "console.log(require('bunavel/auth').generateKey())")`.
 */
export function generateKey(encoding: KeyEncoding = 'base64'): string {
  return encode(randomBytes(KEY_LENGTH), encoding);
}

/**
 * A 32-byte key derived from a high-entropy secret (an APP_KEY, a master key) with
 * HKDF-SHA256. Use `info` to get independent keys from one secret: `{ info: 'cookies' }`,
 * `{ info: 'blind-index' }`. For a passphrase a person chose, use deriveKeyFromPassphrase().
 *
 * `secret` is taken as raw bytes: a string is its UTF-8, not decoded from base64 or hex as a
 * key is elsewhere, so `deriveKey(process.env.APP_KEY!)` works whatever the variable holds.
 */
export function deriveKey(secret: string | Uint8Array, options: DeriveKeyOptions = {}): Uint8Array {
  if (typeof secret !== 'string' && !(secret instanceof Uint8Array))
    throw new TypeError('Encryption: deriveKey() takes a string or a Uint8Array secret');

  const ikm = toBytes(secret);

  if (ikm.byteLength === 0) throw new TypeError('Encryption: deriveKey() needs a non-empty secret');

  const salt = options.salt === undefined ? new Uint8Array(0) : toBytes(options.salt);

  return new Uint8Array(hkdfSync('sha256', ikm, salt, toBytes(options.info ?? ''), KEY_LENGTH));
}

/**
 * A 32-byte key from a passphrase, with scrypt (N=2^15, r=8, p=1: about 60 ms), which makes
 * guessing it slow, unlike HKDF. Keep the `salt` (16+ random bytes) beside what it encrypts.
 */
export function deriveKeyFromPassphrase(
  passphrase: string,
  salt: string | Uint8Array,
  options: { cost?: number } = {},
): Uint8Array {
  if (typeof passphrase !== 'string' || passphrase === '')
    throw new TypeError('Encryption: deriveKeyFromPassphrase() needs a non-empty passphrase');

  const s = toBytes(salt);

  if (s.byteLength < 16)
    throw new TypeError('Encryption: deriveKeyFromPassphrase() needs a salt of at least 16 bytes');

  const N = options.cost ?? 2 ** 15;

  if (!Number.isSafeInteger(N) || N < 2 ** 14 || !Number.isInteger(Math.log2(N)))
    throw new RangeError(
      'Encryption: deriveKeyFromPassphrase() cost must be a power of 2, at least 2^14',
    );

  return new Uint8Array(
    scryptSync(passphrase, s, KEY_LENGTH, { N, r: 8, p: 1, maxmem: 256 * N * 8 + 1024 * 1024 }),
  );
}

/** The bytes to compare, or undefined for ill-formed text (it never equals anything). */
function comparable(value: string | Uint8Array, side: string): Uint8Array | undefined {
  if (value instanceof Uint8Array) return value;

  // A wrong type is the caller's bug, not input: say so.
  if (typeof value !== 'string')
    throw new TypeError(`safeEqual(): ${side} must be a string or a Uint8Array`);

  // A lone surrogate would encode as U+FFFD, making two different strings compare equal.
  return value.isWellFormed() ? encoder.encode(value) : undefined;
}

/**
 * Compare two strings (as UTF-8) or byte arrays in constant time for equal lengths. A string
 * that isn't well-formed Unicode (a lone surrogate) never compares equal: false, not a throw,
 * since it is usually attacker input. Only a value of the wrong type throws.
 */
export function safeEqual(a: string | Uint8Array, b: string | Uint8Array): boolean {
  const x = comparable(a, 'the first argument');
  const y = comparable(b, 'the second argument');

  if (x === undefined || y === undefined) {
    const some = x ?? y ?? EMPTY;

    timingSafeEqual(some, some);

    return false;
  }

  // Compared even when lengths differ, so the time doesn't say how far a guess got.
  if (x.byteLength !== y.byteLength) {
    timingSafeEqual(x, x);

    return false;
  }

  return timingSafeEqual(x, y);
}
