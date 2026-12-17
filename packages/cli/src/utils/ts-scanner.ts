/**
 * A small TypeScript tokenizer: enough to find `@Module({...})`, its arrays and the import block
 * without a parser dependency. Strings, template literals (with nested `${}`), comments and regex
 * literals are single tokens, so brackets and commas inside them never count.
 */
export type TokenKind = 'ident' | 'punct' | 'string' | 'template' | 'number' | 'comment' | 'regex';

export interface Token {
  kind: TokenKind;
  start: number;
  end: number;
  /** The token's source text. */
  text: string;
}

const IDENT_START = /[A-Za-z_$\u0080-￿]/;
const IDENT_PART = /[A-Za-z0-9_$\u0080-￿]/;
/** After these, `/` starts a regex rather than dividing. */
const REGEX_AFTER_PUNCT = new Set('( , = : [ ! & | ? { } ; + - * % < > ~ ^'.split(' '));
const REGEX_AFTER_WORD = new Set([
  'return',
  'typeof',
  'case',
  'do',
  'else',
  'in',
  'of',
  'new',
  'void',
  'yield',
  'await',
]);

export class ScanError extends Error {}

function skipString(src: string, i: number): number {
  const quote = src[i];

  for (i++; i < src.length; i++) {
    if (src[i] === '\\') i++;
    else if (src[i] === quote) return i + 1;
    else if (src[i] === '\n') break;
  }

  throw new ScanError('unterminated string');
}

/**
 * Skips a template literal starting at the backtick. Each `${...}` is scanned as code, so strings,
 * regexes, comments and nested templates inside it can hold any character.
 */
function skipTemplate(src: string, i: number): number {
  for (i++; i < src.length; i++) {
    const ch = src[i];

    if (ch === '\\') i++;
    else if (ch === '`') return i + 1;
    else if (ch === '$' && src[i + 1] === '{') i = scan(src, i + 2, [], true);
  }

  throw new ScanError('unterminated template literal');
}

function skipRegex(src: string, i: number): number {
  let inClass = false;

  for (i++; i < src.length; i++) {
    const ch = src[i];

    if (ch === '\\') i++;
    else if (ch === '[') inClass = true;
    else if (ch === ']') inClass = false;
    else if (ch === '/' && !inClass) {
      i++;

      while (i < src.length && /[a-z]/i.test(src[i]!)) i++;

      return i;
    } else if (ch === '\n') break;
  }

  throw new ScanError('unterminated regex');
}

export function tokenize(src: string): Token[] {
  const tokens: Token[] = [];

  scan(src, 0, tokens, false);

  return tokens;
}

/**
 * Tokenizes `src` from `i` into `tokens`. With `untilBrace` (a template's `${...}`), stops at the
 * `}` that closes it and returns its index; otherwise runs to the end.
 */
function scan(src: string, i: number, tokens: Token[], untilBrace: boolean): number {
  let depth = 0;
  const push = (kind: TokenKind, start: number, end: number) =>
    tokens.push({ kind, start, end, text: src.slice(start, end) });

  /** The `n`th token back, comments skipped (0: the last one). */
  const significant = (n: number) => {
    for (let k = tokens.length - 1; k >= 0; k--) {
      if (tokens[k]!.kind === 'comment') continue;

      if (n-- === 0) return tokens[k];
    }

    return undefined;
  };

  /** Whether a token ends an operand (`x`, `1`, `'s'`, `)`, `]`), so `!`/`++`/`--` after it is postfix. */
  const endsOperand = (t: Token | undefined) =>
    !!t &&
    ((t.kind === 'ident' && !REGEX_AFTER_WORD.has(t.text)) ||
      t.kind === 'number' ||
      t.kind === 'string' ||
      t.kind === 'template' ||
      (t.kind === 'punct' && (t.text === ')' || t.text === ']')));

  /** `x! /`, `i++ /`, `i-- /`: after a postfix operator, `/` divides. */
  const afterPostfix = () => {
    const prev = significant(0);
    const before = significant(1);

    if (prev?.text === '!') return endsOperand(before);

    if ((prev?.text === '+' || prev?.text === '-') && before?.text === prev.text)
      return before.end === prev.start && endsOperand(significant(2));

    return false;
  };

  while (i < src.length) {
    const ch = src[i]!;

    if (/\s/.test(ch)) {
      i++;
    } else if (ch === '/' && src[i + 1] === '/') {
      const end = src.indexOf('\n', i);
      const stop = end < 0 ? src.length : end;

      push('comment', i, stop);
      i = stop;
    } else if (ch === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2);

      if (end < 0) throw new ScanError('unterminated comment');

      push('comment', i, end + 2);
      i = end + 2;
    } else if (ch === "'" || ch === '"') {
      const end = skipString(src, i);

      push('string', i, end);
      i = end;
    } else if (ch === '`') {
      const end = skipTemplate(src, i);

      push('template', i, end);
      i = end;
    } else if (IDENT_START.test(ch)) {
      let end = i + 1;

      while (end < src.length && IDENT_PART.test(src[end]!)) end++;

      push('ident', i, end);
      i = end;
    } else if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(src[i + 1] ?? ''))) {
      let end = i + 1;

      while (end < src.length && /[0-9a-zA-Z_.]/.test(src[end]!)) end++;

      push('number', i, end);
      i = end;
    } else if (ch === '/') {
      const prev = significant(0);
      const regex =
        !afterPostfix() &&
        (!prev ||
          (prev.kind === 'punct' && REGEX_AFTER_PUNCT.has(prev.text)) ||
          (prev.kind === 'ident' && REGEX_AFTER_WORD.has(prev.text)));
      let end: number | undefined;

      try {
        end = regex ? skipRegex(src, i) : undefined;
      } catch (error) {
        // Inside a template's `${...}`, a `/` the heuristic misreads is a division: the
        // interpolation still has to end at its `}`.
        if (!untilBrace) throw error;
      }

      if (end !== undefined) {
        push('regex', i, end);
        i = end;
      } else {
        push('punct', i, i + 1);
        i++;
      }
    } else {
      if (untilBrace && ch === '}' && depth === 0) return i;

      if (ch === '{') depth++;
      else if (ch === '}') depth--;

      push('punct', i, i + 1);
      i++;
    }
  }

  if (untilBrace) throw new ScanError('unterminated template literal');

  return i;
}

const OPEN: Record<string, string> = { '(': ')', '[': ']', '{': '}' };

/** Index of the token closing the bracket at `open`. Throws if brackets don't balance. */
export function matching(tokens: Token[], open: number): number {
  const stack: string[] = [];

  for (let k = open; k < tokens.length; k++) {
    const t = tokens[k]!;

    if (t.kind !== 'punct') continue;

    if (OPEN[t.text]) stack.push(OPEN[t.text]!);
    else if (t.text === ')' || t.text === ']' || t.text === '}') {
      if (stack.pop() !== t.text) throw new ScanError(`unbalanced "${t.text}"`);

      if (stack.length === 0) return k;
    }
  }

  throw new ScanError('unclosed bracket');
}

/**
 * Splits the tokens strictly between `open` and its closing bracket at top-level commas.
 * Each part lists token indexes without comments; `trailingComma` tells whether the last part
 * is followed by a comma.
 */
export function splitTopLevel(tokens: Token[], open: number, close: number) {
  const parts: number[][] = [];
  let current: number[] = [];
  let trailingComma = false;

  for (let k = open + 1; k < close; k++) {
    const t = tokens[k]!;

    if (t.kind === 'comment') continue;

    if (t.kind === 'punct' && OPEN[t.text]) {
      const end = matching(tokens, k);

      for (let j = k; j <= end; j++) if (tokens[j]!.kind !== 'comment') current.push(j);

      k = end;
      trailingComma = false;
      continue;
    }

    if (t.kind === 'punct' && t.text === ',') {
      parts.push(current);
      current = [];
      trailingComma = true;
      continue;
    }

    current.push(k);
    trailingComma = false;
  }

  if (current.length) parts.push(current);

  return { parts: parts.filter((p) => p.length > 0), trailingComma };
}
