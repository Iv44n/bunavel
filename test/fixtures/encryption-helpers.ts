import { EncryptionError } from 'bunavel/auth';

// 0x00..0x1f, as base64 and hex.
export const SEQ_KEY_B64 = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=';
export const SEQ_KEY_HEX = '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f';
/**
 * Made with crypto.subtle (an independent AES-GCM): key 0x00..0x1f, IV 0xa0..0xab, aad
 * `v1.golden.` + 'row-7', plaintext 'attack at dawn'. Locks the token format.
 */
export const GOLDEN = 'v1.golden.oKGio6Slpqeoqaqrh2wITCagIt4WReOycBQcfsyxbqYVnJXTHIy7NHIx';

/** The EncryptionError code `fn` throws, or undefined when it doesn't throw. */
export const codeOf = (fn: () => unknown): string | undefined => {
  try {
    fn();
  } catch (error) {
    if (error instanceof EncryptionError) return error.code;

    throw error;
  }

  return undefined;
};

export const b64urlDecode = (s: string) => new Uint8Array(Buffer.from(s, 'base64url'));
export const b64urlEncode = (b: Uint8Array) => Buffer.from(b).toString('base64url');
