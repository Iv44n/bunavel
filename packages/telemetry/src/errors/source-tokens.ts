/**
 * The nesting at a line boundary, innermost last: -1 for a template literal's text, -2
 * for a block comment, -3 / -4 for a `'` / `"` string continued by a trailing backslash,
 * n >= 0 for a `${...}` expression with n braces of its own open. Empty: plain code.
 */
export type TemplateStack = readonly number[];

/** Where the string and template literals of a line are. */
export interface LiteralScan {
  /** [start, end) of each string literal's, and each run of template text's, characters. */
  literals: Array<[number, number]>;
  /**
   * The nesting at the end of the line; null when it can't be followed (nested too deep, or
   * the reading lost track: a string left open with no backslash, a regex read as a
   * division). The line and every line after it are then in doubt.
   */
  stack: TemplateStack | null;
  /**
   * The line couldn't be read with certainty (a `/` that may divide or start a regex, a
   * regex holding a quote): what's a string on it is in doubt, and it isn't shown.
   */
  ambiguous: boolean;
}

/** Templates nested in `${}` followed at most; deeper, the reading is in doubt. */
export const MAX_NESTING = 32;

/** A quoted string continued on the next line by a trailing backslash, by its quote. */
export const CONTINUED: Record<string, number> = { "'": -3, '"': -4 };
export const QUOTE_OF: Record<number, string> = { [-3]: "'", [-4]: '"' };

/** A quote or backtick. */
export const QUOTE = /["'`]/;

/**
 * Characters after which a `/` starts a regex literal. After `!`, `}`, `+` or `-` it could
 * be either (`done! / total`, `{v} />`, `i++ / 2`): such a line is in doubt.
 */
const BEFORE_REGEX = new Set('(,=:[&|?{;*%>~^');
const EITHER = new Set('!}+-');

/** Keywords after which a `/` starts a regex literal. */
const KEYWORDS_BEFORE_REGEX = new Set([
  'return',
  'typeof',
  'case',
  'do',
  'else',
  'in',
  'of',
  'void',
  'yield',
  'await',
  'throw',
  'new',
  'delete',
  'instanceof',
  'default',
]);

/** `[A-Za-z0-9_$]`, by character code (this runs for every character of a line). */
export function isWordChar(c: string): boolean {
  const code = c.charCodeAt(0);

  return (
    (code >= 97 && code <= 122) ||
    (code >= 65 && code <= 90) ||
    (code >= 48 && code <= 57) ||
    code === 95 ||
    code === 36
  );
}

/**
 * How a quoted string read from some index ends on its line: `closed` at the quote `end`,
 * `continued` by a backslash at the line's end (it goes on on the next line), or `lost`:
 * the line ends with the string open, which valid code never does, so the reading went
 * wrong somewhere (JSX text such as `<p>don't</p>`, a regex read as a division).
 */
export type StringEnd = { kind: 'closed'; end: number } | { kind: 'continued' } | { kind: 'lost' };

/** Reads a string's characters from `from` to its closing `quote`. */
export function closeString(line: string, from: number, quote: string): StringEnd {
  for (let end = from; end < line.length; end++) {
    if (line[end] === '\\') {
      if (end + 1 === line.length) return { kind: 'continued' };

      end++;
    } else if (line[end] === quote) return { kind: 'closed', end };
  }

  return { kind: 'lost' };
}

/** The index of the `/` closing a regex opened at `i`, or -1 when the line ends first. */
export function closeRegex(line: string, i: number): number {
  let inClass = false;

  for (let end = i + 1; end < line.length; end++) {
    const d = line[end];

    if (d === '\\') end++;
    else if (d === '[') inClass = true;
    else if (d === ']') inClass = false;
    else if (d === '/' && !inClass) return end;
  }

  return -1;
}

/**
 * Whether a `/` at `i` read as a division may be a regex holding a quote or backtick
 * (`if (x) /`/.test(s)`): the next `/` on the line has one before it. Read wrongly, that
 * quote would open a string or template that isn't there.
 */
export function quoteBeforeNextSlash(line: string, i: number): boolean {
  const next = line.indexOf('/', i + 1);

  return next > 0 && QUOTE.test(line.slice(i + 1, next));
}

/**
 * How a `/` reads after `prev` (the last code character, `before` the one before it, `word`
 * the word it ends): a regex; a division; a division that may be a regex after `)`
 * (`if (x) /re/`, `after-paren`); or either, in doubt (`done! / total`, `{v} />`).
 */
export function slashReading(
  prev: string,
  before: string,
  word: string,
): 'regex' | 'division' | 'after-paren' | 'doubt' {
  if (KEYWORDS_BEFORE_REGEX.has(word)) return 'regex';

  if (prev === ')') return 'after-paren';

  if (isWordChar(prev) || prev === ']') return 'division';

  // `!` where a value can't end (`(!/re/`, `= !/re/`) is a not: a regex follows it.
  if (prev === '!' && (before === '' || BEFORE_REGEX.has(before))) return 'regex';

  if (EITHER.has(prev) || (prev !== '' && !BEFORE_REGEX.has(prev))) return 'doubt';

  return 'regex';
}
