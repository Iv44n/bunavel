import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { CIPHER, IV_LENGTH, KEY_ID, TAG_LENGTH, TOKEN_VERSION } from '../encryption.constants';
import { EncryptionError } from '../encryption.error';
import type { ParsedKey } from './encryption-key.util';

/** A token split into its parts, not yet decrypted. @internal */
export interface TokenParts {
  keyId: string;
  /** `v1.<key id>.`: authenticated with every encryption, so the header can't be swapped. */
  header: string;
  payload: Uint8Array;
}

const encoder = new TextEncoder();
const EMPTY = new Uint8Array(0);

function aadOf(header: string, aad: Uint8Array | undefined): Buffer {
  const h = encoder.encode(header);

  if (!aad || aad.byteLength === 0) return Buffer.from(h.buffer, 0, h.byteLength);

  return Buffer.concat([h, aad]);
}

/**
 * AES-256-GCM with node:crypto (BoringSSL under Bun; synchronous and much faster than
 * crypto.subtle for small values, see bench/encryption.ts). The token is
 * `v1.<key id>.<base64url(iv ‖ ciphertext ‖ tag)>`.
 * @internal
 */
export function seal(key: ParsedKey, plaintext: Uint8Array, aad?: Uint8Array): string {
  const header = `${TOKEN_VERSION}.${key.id}.`;
  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv(CIPHER, key.bytes, iv, { authTagLength: TAG_LENGTH });

  cipher.setAAD(aadOf(header, aad));
  const body = cipher.update(plaintext);
  const final = cipher.final();
  const out = Buffer.allocUnsafe(IV_LENGTH + body.byteLength + final.byteLength + TAG_LENGTH);

  iv.copy(out, 0);
  body.copy(out, IV_LENGTH);
  final.copy(out, IV_LENGTH + body.byteLength);
  cipher.getAuthTag().copy(out, out.byteLength - TAG_LENGTH);

  return header + out.toString('base64url');
}

const malformed = () =>
  new EncryptionError(
    'malformed',
    `not an encrypted token (expected ${TOKEN_VERSION}.<key id>.<payload>)`,
  );

/** Check a token's shape and decode it; the key isn't needed yet. @internal */
export function parseToken(token: string): TokenParts {
  if (typeof token !== 'string') throw malformed();

  const first = token.indexOf('.');
  const second = first === -1 ? -1 : token.indexOf('.', first + 1);

  if (second === -1 || token.slice(0, first) !== TOKEN_VERSION) throw malformed();

  const keyId = token.slice(first + 1, second);
  const text = token.slice(second + 1);

  if (!KEY_ID.test(keyId) || text.length % 4 === 1 || text.includes('=')) throw malformed();

  // Strict base64url, natively: the alphabet only, and a canonical last chunk (no stray low
  // bits that would spell the same bytes another way). Padding is added for its sake.
  let payload: Uint8Array;

  try {
    payload = fromBase64(text + PAD[text.length % 4]!, STRICT);
  } catch {
    throw malformed();
  }

  // It skips whitespace: any would leave fewer bytes than the length promises.
  if (payload.byteLength !== Math.floor((text.length * 3) / 4)) throw malformed();

  if (payload.byteLength < IV_LENGTH + TAG_LENGTH) throw malformed();

  return { keyId, header: token.slice(0, second + 1), payload };
}

const PAD = ['', '', '==', '='];
const STRICT = { alphabet: 'base64url', lastChunkHandling: 'strict' } as const;
// Uint8Array.fromBase64 (Bun implements it natively); TypeScript's lib doesn't declare it yet.
const fromBase64 = (
  Uint8Array as unknown as {
    fromBase64(text: string, options: typeof STRICT): Uint8Array;
  }
).fromBase64.bind(Uint8Array);

/** Decrypt parsed parts with `key` (the one their id names). @internal */
export function open(parts: TokenParts, key: ParsedKey, aad?: Uint8Array): Buffer {
  const { payload } = parts;
  const iv = payload.subarray(0, IV_LENGTH);
  const tag = payload.subarray(payload.byteLength - TAG_LENGTH);

  try {
    const decipher = createDecipheriv(CIPHER, key.bytes, iv, { authTagLength: TAG_LENGTH });

    decipher.setAAD(aadOf(parts.header, aad ?? EMPTY));
    decipher.setAuthTag(tag);
    const body = decipher.update(payload.subarray(IV_LENGTH, payload.byteLength - TAG_LENGTH));
    const final = decipher.final();

    return final.byteLength === 0 ? body : Buffer.concat([body, final]);
  } catch {
    // The tag check is constant-time inside BoringSSL; which byte was wrong isn't knowable.
    throw new EncryptionError(
      'failed',
      'the token failed to decrypt (tampered with, another key, or a different aad)',
    );
  }
}
