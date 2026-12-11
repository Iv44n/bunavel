const encoder = new TextEncoder();

/**
 * Percent-decode a path segment exactly as Bun does for route params (probed and fuzzed
 * against Bun.serve): `%XX` is a byte; `%` followed by two characters that aren't hex is
 * one U+FFFD (`%zz` → `�`); a `%` with fewer than two characters left is U+FFFD on its own
 * (`a%2` → `a�2`). Bytes then decode as UTF-8, where an ill-formed sequence (overlong,
 * surrogate, out of range, truncated) becomes a single U+FFFD and a BOM is kept.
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
      } else if (part.length - i < 3) {
        bytes.push(INVALID);
      } else {
        const hex = part.slice(i + 1, i + 3);

        bytes.push(/^[0-9a-fA-F]{2}$/.test(hex) ? parseInt(hex, 16) : INVALID);
        i += 2;
      }
    }

    return decodeUtf8(bytes);
  }
}

/** Marks a malformed escape in the byte stream; never a continuation byte, so it can't join a sequence. */
const INVALID = -1;

function decodeUtf8(bytes: number[]): string {
  let out = '';

  for (let i = 0; i < bytes.length;) {
    const lead = bytes[i]!;

    if (lead >= 0 && lead < 0x80) {
      out += String.fromCharCode(lead);
      i++;
      continue;
    }

    // Sequence length from the lead byte; anything else (continuation byte, 0xF8+, a bad escape) is one U+FFFD.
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
