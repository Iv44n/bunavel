/** Where each kind of SQL token starting at a given index ends: the scanner's helpers. */

export const isWordStart = (c: number): boolean =>
  (c >= 97 && c <= 122) || (c >= 65 && c <= 90) || c === 95 || c > 127;
export const isDigit = (c: number): boolean => c >= 48 && c <= 57;
export const isWord = (c: number): boolean => isWordStart(c) || isDigit(c) || c === 36;

/**
 * Where a quoted region starting at `i` (its opening quote) ends, past the closing quote.
 * `escape`: a backslash escapes the next character (`E'...'`). `ambiguous` (MySQL): so it
 * does, but a backslash before the quote is ambiguous: an escape by default,
 * an ordinary character under NO_BACKSLASH_ESCAPES (`escape '\\'`). Read wrongly, everything
 * after would be read inside out and its literals kept, so the rest of the text is taken as
 * the string instead.
 */
export function quoted(
  text: string,
  i: number,
  close: string,
  backslash: 'escape' | 'ambiguous' | false,
): number {
  for (let j = i + 1; j < text.length; j++) {
    const c = text[j];

    if (backslash && c === '\\') {
      if (backslash === 'ambiguous' && text[j + 1] === close) return text.length;

      j++;
      continue;
    }

    if (c === close) {
      // A doubled quote is an escaped one.
      if (text[j + 1] === close) {
        j++;
        continue;
      }

      return j + 1;
    }
  }

  return text.length;
}

/** Where a Postgres dollar-quoted string (`$$...$$`, `$tag$...$tag$`) starting at `i` ends, or -1. */
export function dollarQuoted(text: string, i: number): number {
  let j = i + 1;

  while (j < text.length && isWord(text.charCodeAt(j)) && text[j] !== '$') j++;

  if (text[j] !== '$') return -1;

  const tag = text.slice(i, j + 1);
  const end = text.indexOf(tag, j + 1);

  return end === -1 ? text.length : end + tag.length;
}

/** Where a block comment starting at `i` ends: at the first `*\/`. */
export function blockCommentEnd(text: string, i: number): number {
  const close = text.indexOf('*/', i + 2);

  return close === -1 ? text.length : close + 2;
}

/** Where a nesting block comment starting at `i` ends: `/* a /* b *\/ c *\/` is one. */
export function nestedCommentEnd(text: string, i: number): number {
  let depth = 0;

  for (let j = i; j < text.length - 1; j++) {
    if (text[j] === '/' && text[j + 1] === '*') {
      depth++;
      j++;
    } else if (text[j] === '*' && text[j + 1] === '/') {
      j++;

      if (--depth === 0) return j + 1;
    }
  }

  return text.length;
}

const CLOSING: Record<string, string> = { '[': ']', '{': '}', '(': ')', '<': '>' };

/**
 * Where an Oracle alternative-quoted string ends, its `q'` at `i - 2`: `q'[...]'`, `q'{...}'`,
 * `q'!...!'`, closed by the delimiter (its pair for brackets) followed by a quote.
 */
export function alternativeQuoted(text: string, i: number): number {
  const open = text[i];

  if (open === undefined) return text.length;

  const close = `${CLOSING[open] ?? open}'`;
  const end = text.indexOf(close, i + 1);

  return end === -1 ? text.length : end + 2;
}

/**
 * Where a number literal starting at `i` ends: `42`, `1.5e3`, `1_000_000`, and `0x1f`, `0b101`,
 * `0o17` (with `_` separators too).
 */
export function numberEnd(text: string, i: number): number {
  let j = i;
  const prefix = text[j] === '0' ? text[j + 1]?.toLowerCase() : undefined;

  if (prefix === 'x' || prefix === 'b' || prefix === 'o') {
    j += 2;

    while (j < text.length && /[0-9a-fA-F_]/.test(text[j]!)) j++;

    return j;
  }

  while (
    j < text.length &&
    (isDigit(text.charCodeAt(j)) ||
      text[j] === '.' ||
      (text[j] === '_' && isDigit(text.charCodeAt(j + 1))))
  )
    j++;

  if (text[j] === 'e' || text[j] === 'E') {
    let k = j + 1;

    if (text[k] === '+' || text[k] === '-') k++;

    if (isDigit(text.charCodeAt(k))) {
      j = k;

      while (j < text.length && isDigit(text.charCodeAt(j))) j++;
    }
  }

  return j;
}

/** Where a run of digits starting at `i` ends (`i` itself when there are none). */
export function digitsEnd(text: string, i: number): number {
  let j = i;

  while (j < text.length && isDigit(text.charCodeAt(j))) j++;

  return j;
}
