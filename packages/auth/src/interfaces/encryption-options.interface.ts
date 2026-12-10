import type { StandardSchemaV1 } from '@bunavel/core';

/**
 * A 32-byte key: the bytes, or text holding them as base64, base64url or 64 hex characters
 * (a `base64:` or `hex:` prefix is allowed), e.g. from `generateKey()` or
 * `openssl rand -base64 32`.
 */
export type KeyMaterial = string | Uint8Array;

/** A key with the id tokens name it by. */
export interface EncryptionKey {
  /**
   * Written into every token it encrypts (letters, digits, `_` and `-`, up to 64), so
   * decrypt() finds it after rotation. Default: a fingerprint of the key.
   */
  id?: string;
  key: KeyMaterial;
}

/** What the plain functions take: one key, a key with its id, or a keyring (first = current). */
export type Keys = KeyMaterial | EncryptionKey | readonly EncryptionKey[];

export interface EncryptionOptions {
  /** Every key that may still decrypt. Add a new key, make it current, re-encrypt, drop the old. */
  keys: readonly EncryptionKey[];
  /** The id of the key new tokens are encrypted with. Default: the first key. */
  current?: string;
  /**
   * The key hash() (the blind index) is computed with; hash() throws without it. A key of its
   * own, kept when the encryption keys rotate, or every stored hash stops matching:
   * `deriveKey(process.env.APP_KEY!, { info: 'blind-index' })`.
   */
  hashKey?: KeyMaterial;
}

export interface EncryptOptions {
  /**
   * Additional authenticated data: not stored in the token, but needed to decrypt it, e.g. the
   * row id, so a token copied onto another row fails to decrypt. An empty aad (`''`) is the
   * same as none.
   */
  aad?: string | Uint8Array;
}

export interface DecryptJsonOptions<T = unknown> extends EncryptOptions {
  /** A Standard Schema (zod, valibot...) the decrypted value must pass, synchronously. */
  schema?: StandardSchemaV1<unknown, T>;
}

export interface HashOptions {
  /**
   * Separates indexes: the same value hashes differently per context (`'users.email'`), so
   * equal values in two columns can't be matched with each other.
   */
  context?: string;
}

export interface DeriveKeyOptions {
  /** HKDF salt. Default: none (zero bytes, as RFC 5869 allows for a high-entropy secret). */
  salt?: string | Uint8Array;
  /** HKDF info: what the key is for, so one secret yields independent keys per use. */
  info?: string | Uint8Array;
}

/** generateKey()'s text encodings, for env files and config. */
export type KeyEncoding = 'base64' | 'base64url' | 'hex';
