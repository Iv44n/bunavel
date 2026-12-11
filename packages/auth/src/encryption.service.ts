import { Injectable, type StandardSchemaV1 } from '@bunavel/core';
import { EncryptionError } from './encryption.error';
import type {
  DecryptJsonOptions,
  EncryptionOptions,
  EncryptOptions,
  HashOptions,
} from './interfaces/encryption-options.interface';
import { type ParsedKey, parseKey, parseKeyMaterial, toBytes } from './utils/encryption-key.util';
import { open, parseToken, seal } from './utils/encryption-token.util';

// ignoreBOM: a leading U+FEFF is part of the text, not a marker to strip.
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

/**
 * Authenticated encryption (AES-256-GCM) with key rotation, plus a blind index for lookups.
 * Inject it (see EncryptionModule) or construct one: `new Encryption({ keys: [{ id, key }] })`.
 *
 *   const token = encryption.encrypt(user.ssn, { aad: user.id }); // 'v1.2025.…'
 *   const ssn = encryption.decrypt(token, { aad: user.id });
 *   if (encryption.needsReencrypt(token)) save(encryption.reencrypt(token, { aad: user.id }));
 *
 * Synchronous: node:crypto's AES-GCM runs inline and is many times faster than
 * crypto.subtle's for values of a few KB. A fresh random IV per encryption; keep a key below
 * about 2^32 encryptions (rotate long before that).
 */
@Injectable()
export class Encryption {
  private readonly keys = new Map<string, ParsedKey>();
  private readonly current: ParsedKey;
  private readonly hasher: Bun.CryptoHasher | undefined;

  constructor(options: EncryptionOptions) {
    if (!options || !Array.isArray(options.keys) || options.keys.length === 0)
      throw new TypeError('Encryption: keys must list at least one key');

    options.keys.forEach((entry, i) => {
      const key = parseKey(entry, `keys[${i}]`);

      if (this.keys.has(key.id))
        throw new TypeError(`Encryption: two keys have the id '${key.id}'`);

      this.keys.set(key.id, key);
    });
    const current =
      options.current === undefined
        ? this.keys.values().next().value
        : this.keys.get(options.current);

    if (!current)
      throw new TypeError(
        `Encryption: current is '${options.current}', which isn't among the keys' ids`,
      );

    this.current = current;

    // Keyed once, copied per hash (an HMAC hasher can't be reused after digest()). Its own
    // key, never derived from the encryption keys: rotating those mustn't change the hashes.
    if (options.hashKey !== undefined)
      this.hasher = new Bun.CryptoHasher('sha256', parseKeyMaterial(options.hashKey, 'hashKey'));
  }

  /** The id new tokens carry. */
  get currentKeyId(): string {
    return this.current.id;
  }

  /** Encrypt text (as UTF-8) or bytes with the current key, to a `v1.<key id>.<payload>` token. */
  encrypt(data: string | Uint8Array, options?: EncryptOptions): string {
    if (typeof data !== 'string' && !(data instanceof Uint8Array))
      throw new TypeError(
        'Encryption: encrypt() takes a string or a Uint8Array (encryptJson() for values)',
      );

    return seal(this.current, toBytes(data), aadOf(options));
  }

  /** The text in a token from encrypt(). Throws EncryptionError (see its `code`). */
  decrypt(token: string, options?: EncryptOptions): string {
    const bytes = this.decryptBytes(token, options);

    try {
      return decoder.decode(bytes);
    } catch {
      throw new EncryptionError(
        'invalid_content',
        'the token holds bytes, not UTF-8 text (use decryptBytes())',
      );
    }
  }

  /** The bytes in a token from encrypt(). */
  decryptBytes(token: string, options?: EncryptOptions): Uint8Array {
    const parts = parseToken(token);
    const key = this.keys.get(parts.keyId);

    if (!key)
      throw new EncryptionError(
        'unknown_key',
        `the token was encrypted with key '${parts.keyId}', which isn't configured`,
      );

    const out = open(parts, key, aadOf(options));

    return new Uint8Array(out.buffer, out.byteOffset, out.byteLength);
  }

  /** JSON.stringify(value), encrypted. */
  encryptJson(value: unknown, options?: EncryptOptions): string {
    const text = JSON.stringify(value);

    if (text === undefined)
      throw new TypeError('Encryption: encryptJson() got a value JSON cannot hold');

    return this.encrypt(text, options);
  }

  /** The value in a token from encryptJson(), checked against `schema` when given. */
  decryptJson<T = unknown>(token: string, options?: DecryptJsonOptions<T>): T {
    const text = this.decrypt(token, options);
    let value: unknown;

    try {
      value = JSON.parse(text);
    } catch {
      // No cause: the parser's message quotes the plaintext.
      throw new EncryptionError('invalid_content', 'the token decrypted, but not to JSON');
    }

    const schema = options?.schema;

    if (!schema) return value as T;

    const result = schema['~standard'].validate(value);

    if (result instanceof Promise) {
      result.catch(() => {});
      throw new TypeError('Encryption: decryptJson() needs a synchronous schema');
    }

    // Only where it failed: issue messages may quote the decrypted values.
    if (result.issues)
      throw new EncryptionError(
        'invalid_content',
        `the decrypted value failed its schema (${issueCount(result.issues)})`,
      );

    return result.value;
  }

  /** Whether the token was encrypted with a key other than the current one. Throws on a malformed token. */
  needsReencrypt(token: string): boolean {
    return parseToken(token).keyId !== this.current.id;
  }

  /**
   * The token's content encrypted again with the current key. A token already under it is
   * checked (decrypted with `aad`) and returned as is; anything that doesn't verify throws.
   */
  reencrypt(token: string, options?: EncryptOptions): string {
    const bytes = this.decryptBytes(token, options);

    if (!this.needsReencrypt(token)) return token;

    return seal(this.current, bytes, aadOf(options));
  }

  /**
   * A deterministic HMAC-SHA256 of `value` (base64url, 43 characters), for finding encrypted
   * rows by an exact value: store `hash(email)` beside `encrypt(email)` and query by it.
   * Normalize first (`email.trim().toLowerCase()`): different spellings hash differently.
   * Needs `hashKey`, a key of its own, so rotating the encryption keys leaves hashes alone.
   */
  hash(value: string | Uint8Array, options?: HashOptions): string {
    if (!this.hasher)
      throw new Error(
        "Encryption: hash() needs a hashKey (EncryptionModule.forRoot({ keys, hashKey })), e.g. deriveKey(secret, { info: 'blind-index' }); it must stay the same across key rotations",
      );

    if (typeof value !== 'string' && !(value instanceof Uint8Array))
      throw new TypeError('Encryption: hash() takes a string or a Uint8Array');

    const context = options?.context ?? '';

    if (typeof context !== 'string' || context.includes('\u0000'))
      throw new TypeError('Encryption: hash() context must be a string without NUL characters');

    // Always the context (maybe empty) and a NUL first: no (context, value) pair reads as another.
    return this.hasher.copy().update(context).update('\u0000').update(value).digest('base64url');
  }
}

/** How many issues, nothing more: paths hold the decrypted value's own keys. */
function issueCount(issues: ReadonlyArray<StandardSchemaV1.Issue>): string {
  return issues.length === 1 ? '1 issue' : `${issues.length} issues`;
}

function aadOf(options: EncryptOptions | undefined): Uint8Array | undefined {
  const aad = options?.aad;

  if (aad === undefined) return undefined;

  if (typeof aad !== 'string' && !(aad instanceof Uint8Array))
    throw new TypeError('Encryption: aad must be a string or a Uint8Array');

  return toBytes(aad);
}
