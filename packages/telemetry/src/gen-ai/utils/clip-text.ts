import { isSecretKey, redactText } from '@bunavel/core/internal';
import { CONTENT_MARGIN } from '../gen-ai.constants';

export interface Budget {
  left: number;
}

/**
 * A pair whose quotes are escaped (`\"password\":\"x\"`, `\\\"key\\\": 1`): JSON text inside
 * a JSON string, at any level. The closing quote's backslashes match the opening one's; the
 * look-behind starts a match only at the start of a run of backslashes, so runs are scanned once.
 */
const ESCAPED_KEY_RE = /(?<![\w.\\-])(\\{1,64})"([A-Za-z][\w.-]{0,63})\1"(\s{0,5}:\s{0,5})/g;

/**
 * Where an escaped value starting at `start` ends, for a pair escaped with `level` backslashes.
 * A quoted value ends at a quote with at most `level` backslashes before it (one with more is
 * a quote a level deeper, inside the value), or at the end of the text (cut inside the value):
 * the text is already bounded. An unquoted one (a number, `true`) ends at `,` `}` `]` a quote, a
 * backslash or a line end.
 */
function escapedValueEnd(text: string, start: number, level: number): number {
  const quoted = text.startsWith(`${'\\'.repeat(level)}"`, start);

  if (quoted) {
    let run = 0;

    for (let i = start + level + 1; i < text.length; i++) {
      const c = text[i];

      // At this level a content backslash is 2(level + 1) backslashes and a deeper quote
      // 2·level + 1: a closing quote's run is always level mod 2(level + 1).
      if (c === '"' && (run <= level || run % (2 * (level + 1)) === level)) return i + 1;

      run = c === '\\' ? run + 1 : 0;
    }

    return text.length;
  }

  let end = start;

  while (end < text.length && !/[,}\]"\\\r\n]/.test(text[end]!)) end++;

  return end;
}

/** Redacts the value of every escaped secret pair (plain pairs are left to the logger's patterns). */
function redactEscapedPairs(text: string): string {
  if (!text.includes('\\"')) return text;

  ESCAPED_KEY_RE.lastIndex = 0;
  let out = '';
  let last = 0;

  for (let m = ESCAPED_KEY_RE.exec(text); m !== null; m = ESCAPED_KEY_RE.exec(text)) {
    const [match, slashes = '', key = ''] = m;
    const start = m.index + match.length;

    if (!isSecretKey(key)) continue;

    const end = escapedValueEnd(text, start, slashes.length);

    if (end === start) continue;

    out += `${text.slice(last, start)}[redacted]`;
    last = end;
    ESCAPED_KEY_RE.lastIndex = end;
  }

  return out + text.slice(last);
}

/**
 * The logger's credential patterns (keys, tokens, URL userinfo, secret pairs). In a tool value,
 * also secret pairs in escaped JSON: text that held JSON but didn't parse (cut at the capture
 * limit, or several documents) keeps JSON strings with JSON in them, whose pairs are escaped.
 */
export function redact(s: string, inTool = false): string {
  const out = redactText(s, Infinity, Infinity, 'credentials');

  return inTool ? redactEscapedPairs(out) : out;
}

/** The JSON length of a string, quotes and escapes included. */
export const jsonLength = (s: string) => JSON.stringify(s).length;

/** The JSON length of the character at `i` (an escape, a pair, a lone surrogate) and its width. */
function charCost(s: string, i: number): [cost: number, width: number] {
  const c = s.charCodeAt(i);

  if (c === 34 || c === 92 || c === 8 || c === 9 || c === 10 || c === 12 || c === 13) return [2, 1];

  if (c < 32) return [6, 1];

  if (c >= 0xd800 && c <= 0xdbff) {
    const next = s.charCodeAt(i + 1);

    return next >= 0xdc00 && next <= 0xdfff ? [2, 2] : [6, 1];
  }

  return c >= 0xdc00 && c <= 0xdfff ? [6, 1] : [1, 1];
}

/** The longest start of `s` whose JSON form (without quotes) is at most `room`, never splitting a pair. */
function cutToJson(s: string, room: number): string {
  let used = 0;
  let i = 0;

  while (i < s.length) {
    const [cost, width] = charCost(s, i);

    if (used + cost > room) break;

    used += cost;
    i += width;
  }

  return s.slice(0, i);
}

/**
 * A text: a bounded slice of it (the budget plus a margin) redacted, then cut so its JSON form
 * (quotes and escapes included) fits what the budget has left.
 */
export function clipText(s: string, budget: Budget, inTool = false): string {
  const keep = Math.max(budget.left - 2, 0);

  if (keep === 0) {
    budget.left -= 2;

    return '';
  }

  const sliced = s.length > keep + CONTENT_MARGIN;
  const redacted = redact(sliced ? s.slice(0, keep + CONTENT_MARGIN) : s, inTool);
  const out =
    sliced || jsonLength(redacted) - 2 > keep ? `${cutToJson(redacted, keep - 1)}…` : redacted;

  budget.left -= jsonLength(out);

  return out;
}
