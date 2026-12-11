import { HEX_KEY } from './encryption.constants';
import { Encryption } from './encryption.service';
import { keyFingerprint, parseKeyMaterial } from './utils/encryption-key.util';
import { parseToken } from './utils/encryption-token.util';
import type {
  DecryptJsonOptions,
  EncryptionKey,
  EncryptOptions,
  HashOptions,
  KeyMaterial,
  Keys,
} from './interfaces/encryption-options.interface';

// Plain functions over the same format as Encryption, for code outside DI (scripts, config
// files, edge handlers). Keys given as text are checked once and cached (they can't change);
// byte keys are checked on every call. Hold an Encryption for hot paths.

const CACHE_LIMIT = 32;
const cache = new Map<string, Encryption>();

const asEntry = (k: KeyMaterial | EncryptionKey): EncryptionKey =>
  typeof k === 'string' || k instanceof Uint8Array ? { key: k } : k;

const entriesOf = (keys: Keys): EncryptionKey[] =>
  Array.isArray(keys)
    ? [...(keys as readonly EncryptionKey[])]
    : [asEntry(keys as KeyMaterial | EncryptionKey)];

function keyring(keys: Keys, hashKey?: KeyMaterial): Encryption {
  const entries = entriesOf(keys);
  const text =
    entries.every((e) => typeof e?.key === 'string') &&
    (hashKey === undefined || typeof hashKey === 'string');

  if (!text) return new Encryption({ keys: entries, hashKey });

  const cacheKey = JSON.stringify([entries.map((e) => [e.id ?? null, e.key]), hashKey ?? null]);
  let enc = cache.get(cacheKey);

  if (!enc) {
    enc = new Encryption({ keys: entries, hashKey });

    if (cache.size >= CACHE_LIMIT) cache.delete(cache.keys().next().value!);

    cache.set(cacheKey, enc);
  }

  return enc;
}

/** Encrypt with `keys` (a keyring: its first key). See Encryption.encrypt(). */
export function encrypt(data: string | Uint8Array, keys: Keys, options?: EncryptOptions): string {
  return keyring(keys).encrypt(data, options);
}

/** Decrypt a token with whichever of `keys` it names. See Encryption.decrypt(). */
export function decrypt(token: string, keys: Keys, options?: EncryptOptions): string {
  return keyring(keys).decrypt(token, options);
}

/** See Encryption.decryptBytes(). */
export function decryptBytes(token: string, keys: Keys, options?: EncryptOptions): Uint8Array {
  return keyring(keys).decryptBytes(token, options);
}

/** See Encryption.encryptJson(). */
export function encryptJson(value: unknown, keys: Keys, options?: EncryptOptions): string {
  return keyring(keys).encryptJson(value, options);
}

/** See Encryption.decryptJson(). */
export function decryptJson<T = unknown>(
  token: string,
  keys: Keys,
  options?: DecryptJsonOptions<T>,
): T {
  return keyring(keys).decryptJson(token, options);
}

/** Whether `token` names a key other than the first of `keys`. */
export function needsReencrypt(token: string, keys: Keys): boolean {
  // Only the token's header and the current key's id: nothing is decrypted.
  const first = entriesOf(keys)[0];

  if (!first) throw new TypeError('Encryption: keys must list at least one key');

  const id = first.id ?? keyFingerprint(parseKeyMaterial(first.key, 'keys[0]'));

  return parseToken(token).keyId !== id;
}

/**
 * A blind index of `value` under `hashKey` (HMAC-SHA256, base64url): the same as
 * `new Encryption({ keys, hashKey }).hash(value, options)`.
 */
export function blindIndex(
  value: string | Uint8Array,
  hashKey: KeyMaterial,
  options?: HashOptions,
): string {
  // The keyring is only there to satisfy Encryption; hash() uses hashKey alone.
  return keyring([{ id: 'index', key: hashKey }], hashKey).hash(value, options);
}

/**
 * Keys from one env value: `id:key` pairs separated by commas, current first, e.g.
 * `APP_KEYS=2025:base64…,2024:base64…`. A lone key without an id gets its fingerprint as id.
 */
export function keysFromEnv(value: string | undefined, name = 'value'): EncryptionKey[] {
  if (typeof value !== 'string' || value.trim() === '')
    throw new TypeError(`Encryption: ${name} is empty; expected id:key pairs separated by commas`);

  return value.split(',').map((part) => {
    const text = part.trim();
    const colon = text.indexOf(':');
    const prefix = colon === -1 ? '' : text.slice(0, colon);

    // 'base64:…' and 'hex:…' are key prefixes, not ids; a 64-hex key has no colon.
    if (colon === -1 || prefix === 'base64' || prefix === 'hex' || HEX_KEY.test(text))
      return { key: text };

    return { id: prefix, key: text.slice(colon + 1) };
  });
}
