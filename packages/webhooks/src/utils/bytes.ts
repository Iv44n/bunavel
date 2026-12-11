const encoder = new TextEncoder();
const decoder = new TextDecoder();

export const utf8 = (text: string): Uint8Array<ArrayBuffer> => encoder.encode(text);
export const fromUtf8 = (bytes: Uint8Array): string => decoder.decode(bytes);

export function concat(...parts: readonly Uint8Array[]): Uint8Array {
  let length = 0;

  for (const p of parts) length += p.byteLength;

  const out = new Uint8Array(length);
  let offset = 0;

  for (const p of parts) {
    out.set(p, offset);
    offset += p.byteLength;
  }

  return out;
}

export const toBase64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64');

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

/** Strict base64 (standard alphabet, padding optional): undefined when it isn't. */
export function fromBase64(text: string): Uint8Array<ArrayBuffer> | undefined {
  const clean = text.trim();

  if (!BASE64.test(clean) || clean.length % 4 === 1) return undefined;

  return new Uint8Array(Buffer.from(clean, 'base64'));
}

/** Strict hex: undefined when it isn't. */
export function fromHex(text: string): Uint8Array<ArrayBuffer> | undefined {
  if (text.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(text)) return undefined;

  return new Uint8Array(Buffer.from(text, 'hex'));
}

/** HMAC over the parts, with Bun's native hasher. */
export function hmac(
  algorithm: 'sha256' | 'sha1' | 'sha512',
  key: Uint8Array,
  ...parts: readonly (Uint8Array | string)[]
): Uint8Array {
  const hasher = new Bun.CryptoHasher(algorithm, key);

  for (const p of parts) hasher.update(p);

  return hasher.digest();
}

export const sha256Hex = (data: string | Uint8Array): string =>
  new Bun.CryptoHasher('sha256').update(data).digest('hex');
