/**
 * Why a token didn't decrypt. Only what is safe to say: a bad tag reads the same whether the
 * ciphertext, the tag, the IV, the key or the aad was wrong.
 * - `malformed`: not a token of this format (or another version).
 * - `unknown_key`: encrypted with a key id that isn't configured.
 * - `failed`: tampered with, encrypted with another key under the same id, or a different aad.
 * - `invalid_content`: decrypted, but not what was asked for (UTF-8 text, JSON, the schema's shape).
 */
export type EncryptionErrorCode = 'malformed' | 'unknown_key' | 'failed' | 'invalid_content';

export class EncryptionError extends Error {
  override readonly name = 'EncryptionError';

  constructor(
    readonly code: EncryptionErrorCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(`Encryption: ${message}`, options);
  }
}
