import { BASE64URL_SEGMENT } from '../jwt.constants';

const encoder = new TextEncoder();
const PAD = ['', '', '==', '='];
const STRICT = { alphabet: 'base64url', lastChunkHandling: 'strict' } as const;
// Uint8Array.fromBase64 (Bun implements it natively); TypeScript's lib doesn't declare it yet.
// Bun's docs show fromBase64 but not its options: the base64url alphabet and strict last-chunk
// handling were probed on Bun 1.5 (the tests pin both), so treat them as unverified upstream.
const fromBase64 = (
  Uint8Array as unknown as {
    fromBase64(text: string, options: typeof STRICT): Uint8Array<ArrayBuffer>;
  }
).fromBase64.bind(Uint8Array);

/** Unpadded base64url (RFC 7515 section 2) of bytes or of a string's UTF-8. @internal */
export function encodeBase64Url(data: string | Uint8Array): string {
  const bytes = typeof data === 'string' ? encoder.encode(data) : data;

  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64url');
}

/**
 * Strict unpadded base64url: the alphabet only, no padding or whitespace, and a canonical last
 * chunk (no stray low bits spelling the same bytes another way). Undefined when it isn't.
 * @internal
 */
export function decodeBase64Url(text: string): Uint8Array<ArrayBuffer> | undefined {
  if (!BASE64URL_SEGMENT.test(text) || text.length % 4 === 1) return undefined;

  try {
    return fromBase64(text + PAD[text.length % 4]!, STRICT);
  } catch {
    return undefined;
  }
}
