const encoder = new TextEncoder();

/**
 * The UTF-8 bytes of `text` after its first `sent` bytes, encoding only that remainder. A
 * code point that `sent` cuts in two contributes its last bytes.
 */
export function utf8Remainder(text: string, sent: number): Uint8Array[] {
  // Usually every unit before the cut is one byte (JSON is mostly ASCII): a native check.
  if (sent <= text.length && Buffer.byteLength(text.slice(0, sent), 'utf8') === sent)
    return [encoder.encode(text.slice(sent))];

  let bytes = 0;
  let i = 0;

  while (i < text.length) {
    const code = text.codePointAt(i)!;
    // A lone surrogate is encoded as U+FFFD: three bytes, as its code point counts here.
    const size = code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
    const units = code < 0x10000 ? 1 : 2;

    if (bytes + size > sent) {
      if (bytes === sent) break;

      const split = encoder.encode(text.slice(i, i + units)).subarray(sent - bytes);

      return [split, encoder.encode(text.slice(i + units))];
    }

    bytes += size;
    i += units;
  }

  return [encoder.encode(text.slice(i))];
}
