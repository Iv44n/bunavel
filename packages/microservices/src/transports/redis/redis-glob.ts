const encoder = new TextEncoder();
/** Redis stops a pattern nested deeper than this (`*` recursion) and calls it no match. */
const MAX_NESTING = 1000;

/**
 * Whether `pattern` matches `text` as Redis matches a PSUBSCRIBE pattern against a channel:
 * a port of its `stringmatchlen`, on the UTF-8 bytes of both, as Redis sees them (so `?`
 * is one byte, and `é` two). `*` any run of bytes, `?` one byte, `[abc]`, `[^abc]` and
 * `[a-z]` a class (`[a-]` is the range from `a` to `]`, an unclosed class runs to the end),
 * and `\x` the byte x itself.
 */
export function globMatch(pattern: string, text: string): boolean {
  return matches(encoder.encode(pattern), encoder.encode(text), false);
}

/**
 * globMatch, as a Redis on any platform decides it: 'unsure' where the answer depends on
 * it. Redis compares the ends of a `[a-z]` range as C `char`s, signed on x86-64 and macOS
 * and unsigned on Linux arm64, so a range with a byte from 0x80 up (a multi-byte character)
 * can match differently from one Redis to the next.
 */
export function globMatchOnAnyRedis(pattern: string, text: string): boolean | 'unsure' {
  const p = encoder.encode(pattern);
  const s = encoder.encode(text);
  const unsigned = matches(p, s, false);

  if (!hasHighRange(p)) return unsigned;

  return matches(p, s, true) === unsigned ? unsigned : 'unsure';
}

/** Whether `p` has a `x-y` inside brackets with a byte from 0x80 up (loosely: any `-`). */
const hasHighRange = (p: Uint8Array): boolean => p.includes(0x2d) && p.some((b) => b >= 0x80);

function matches(p: Uint8Array, s: Uint8Array, signed: boolean): boolean {
  return match(p, 0, p.length, s, 0, s.length, { skipLonger: false, signed }, 0);
}

/** A byte as C reads a `char`: signed (-128..127) or not. */
const charOf = (byte: number, signed: boolean): number =>
  signed && byte >= 0x80 ? byte - 256 : byte;

function match(
  p: Uint8Array,
  pi: number,
  pLen: number,
  s: Uint8Array,
  si: number,
  sLen: number,
  state: { skipLonger: boolean; signed: boolean },
  nesting: number,
): boolean {
  if (nesting > MAX_NESTING) return false;

  while (pLen > 0 && sLen > 0) {
    switch (p[pi]) {
      case 0x2a: {
        // `*`
        while (pLen > 1 && p[pi + 1] === 0x2a) {
          pi++;
          pLen--;
        }

        if (pLen === 1) return true;

        while (sLen > 0) {
          if (match(p, pi + 1, pLen - 1, s, si, sLen, state, nesting + 1)) return true;

          if (state.skipLonger) return false;

          si++;
          sLen--;
        }

        // No match for the rest anywhere further: an earlier `*` covering more can't help.
        state.skipLonger = true;

        return false;
      }

      case 0x3f: // `?`
        si++;
        sLen--;
        break;

      case 0x5b: {
        // `[`
        pi++;
        pLen--;
        const not = p[pi] === 0x5e;

        if (not) {
          pi++;
          pLen--;
        }

        let matched = false;

        for (;;) {
          if (p[pi] === 0x5c && pLen >= 2) {
            pi++;
            pLen--;

            if (p[pi] === s[si]) matched = true;
          } else if (p[pi] === 0x5d) {
            break;
          } else if (pLen === 0) {
            pi--;
            pLen++;
            break;
          } else if (pLen >= 3 && p[pi + 1] === 0x2d) {
            let start = charOf(p[pi]!, state.signed);
            let end = charOf(p[pi + 2]!, state.signed);
            const c = charOf(s[si]!, state.signed);

            if (start > end) [start, end] = [end, start];

            pi += 2;
            pLen -= 2;

            if (c >= start && c <= end) matched = true;
          } else if (p[pi] === s[si]) matched = true;

          pi++;
          pLen--;
        }

        if (not) matched = !matched;

        if (!matched) return false;

        si++;
        sLen--;
        break;
      }

      case 0x5c: // `\`
        if (pLen >= 2) {
          pi++;
          pLen--;
        }

      // falls through
      default:
        if (p[pi] !== s[si]) return false;

        si++;
        sLen--;
        break;
    }

    pi++;
    pLen--;

    if (sLen === 0) {
      while (pLen > 0 && p[pi] === 0x2a) {
        pi++;
        pLen--;
      }

      break;
    }
  }

  return pLen === 0 && sLen === 0;
}

/** Whether `route` has a character Redis reads as a glob: `*`, `?`, `[`, `]` or `\`. */
export const isGlob = (route: string): boolean => /[*?[\]\\]/.test(route);
