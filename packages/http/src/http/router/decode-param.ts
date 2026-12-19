const encoder = new TextEncoder();

/**
 * Percent-decode a path segment exactly as Bun does for route params (probed against
 * Bun.serve, Bun 1.5): `%XX` is a byte; a `%` not followed by two hex digits stays a `%`
 * (`%zz` → `%zz`, `a%2` → `a%2`, `%%41` → `%A`). Bytes then decode as UTF-8, where an
 * ill-formed sequence (overlong, surrogate, out of range, truncated) becomes a single U+FFFD
 * and a BOM is kept.
 */
/** @internal Also used to check per-request middleware decisions against Bun's params. */
export function decodeParam(part: string): string {
  if (!part.includes('%')) return part;

  try {
    return decodeURIComponent(part);
  } catch {
    const bytes: number[] = [];

    for (let i = 0; i < part.length; i++) {
      if (part[i] !== '%') {
        const cp = part.codePointAt(i)!;

        for (const b of encoder.encode(String.fromCodePoint(cp))) bytes.push(b);

        if (cp > 0xffff) i++;
      } else {
        const hex = part.slice(i + 1, i + 3);

        // A malformed escape is a plain `%`; what follows it is read as usual.
        if (/^[0-9a-fA-F]{2}$/.test(hex)) {
          bytes.push(parseInt(hex, 16));
          i += 2;
        } else bytes.push(PERCENT);
      }
    }

    return decodeUtf8(bytes);
  }
}

/** `%`, ASCII: never a continuation byte, so it ends any sequence before it. */
const PERCENT = 0x25;

function decodeUtf8(bytes: number[]): string {
  let out = '';

  for (let i = 0; i < bytes.length;) {
    const lead = bytes[i]!;

    if (lead < 0x80) {
      out += String.fromCharCode(lead);
      i++;
      continue;
    }

    // Sequence length from the lead byte; anything else (continuation byte, 0xF8+) is one U+FFFD.
    const len =
      lead >= 0xc0 && lead < 0xe0
        ? 2
        : lead >= 0xe0 && lead < 0xf0
          ? 3
          : lead >= 0xf0 && lead < 0xf8
            ? 4
            : 1;
    let cp = len === 2 ? lead & 0x1f : len === 3 ? lead & 0x0f : lead & 0x07;
    let n = 1;

    while (n < len && i + n < bytes.length && bytes[i + n]! >= 0x80 && bytes[i + n]! < 0xc0) {
      cp = (cp << 6) | (bytes[i + n]! & 0x3f);
      n++;
    }

    const min = len === 2 ? 0x80 : len === 3 ? 0x800 : 0x10000;
    const valid =
      len > 1 && n === len && cp >= min && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff);

    out += valid ? String.fromCodePoint(cp) : '\ufffd';
    i += n;
  }

  return out;
}
