import {
  closeRegex,
  closeString,
  CONTINUED,
  isWordChar,
  MAX_NESTING,
  QUOTE,
  QUOTE_OF,
  quoteBeforeNextSlash,
  slashReading,
  type LiteralScan,
  type TemplateStack,
} from './source-tokens';

export type { LiteralScan, TemplateStack } from './source-tokens';

/** Scanning state for one line. */
class LineScanner {
  readonly stack: number[];
  readonly literals: Array<[number, number]> = [];
  ambiguous = false;
  /** The reading lost track on this line (see LiteralScan.stack). */
  lost = false;
  /** A `/` on this line was read as a division that may have been a regex. */
  private divided = false;
  /** Where the current run of template text began (-1: not in template text). */
  private text: number;
  /**
   * The last character of code that isn't a space, the one before it, and where the word
   * it ends began.
   */
  private prev = '';
  private before = '';
  private wordStart = -1;

  constructor(
    private readonly line: string,
    start: TemplateStack,
  ) {
    this.stack = [...start];
    this.text = this.stack.at(-1) === -1 ? 0 : -1;
  }

  /** After a value (a literal, a closed template): a `/` divides. */
  private value(): void {
    this.before = this.prev;
    this.prev = ')';
    this.wordStart = -1;
  }

  /** One step inside template text, from `i`; returns the next index. */
  private templateText(i: number): number {
    const line = this.line;
    const c = line[i];

    if (c === '\\') return i + 2;

    if (c === '`') {
      this.literals.push([this.text, i]);
      this.stack.pop();
      this.text = -1;
      this.value();

      return i + 1;
    }

    if (c === '$' && line[i + 1] === '{') {
      this.literals.push([this.text, i]);
      this.stack.push(0);
      this.text = -1;
      this.before = this.prev;
      this.prev = '{';
      this.wordStart = -1;

      return i + 2;
    }

    return i + 1;
  }

  /**
   * A `/` at `i` read as a division that may be a regex (after `)`: `if (x) /re/`; or in
   * doubt): if the regex would hold a quote or backtick, the reading of everything after it
   * hangs on the guess, and the reading stops (fail closed).
   */
  private division(i: number, doubt: boolean): number {
    if (doubt) this.ambiguous = true;

    this.divided = true;

    if (quoteBeforeNextSlash(this.line, i)) this.lost = true;

    return -1;
  }

  /**
   * Where the regex a `/` at `i` starts ends, or -1 when it divides. A `/` that could be
   * either, an unclosed regex, or one holding a quote or backtick puts the line in doubt.
   */
  private regexAt(i: number): number {
    const word = this.wordStart >= 0 ? this.line.slice(this.wordStart, i).trim() : '';
    const reading = slashReading(this.prev, this.before, word);

    if (reading === 'division') return -1;

    if (reading !== 'regex') return this.division(i, reading === 'doubt');

    const end = closeRegex(this.line, i);

    if (end < 0 || QUOTE.test(this.line.slice(i + 1, end))) this.ambiguous = true;

    return end;
  }

  /**
   * A quoted string from `from` (its first character) to its `quote`: its literal, and the
   * index after it; -1 when the line ends inside it (continued, or the reading is lost).
   */
  private string(from: number, quote: string): number {
    const read = closeString(this.line, from, quote);

    if (read.kind === 'closed') {
      this.literals.push([from, read.end]);
      this.value();

      return read.end + 1;
    }

    if (read.kind === 'lost' || this.stack.length >= MAX_NESTING) this.lost = true;
    else {
      this.literals.push([from, this.line.length]);
      this.stack.push(CONTINUED[quote]!);
    }

    return -1;
  }

  /** Scans the line; false when the reading can't be followed past it (see LiteralScan). */
  run(): boolean {
    const line = this.line;
    const stack = this.stack;
    let i = 0;

    while (i < line.length && !this.lost) {
      const top = stack.at(-1);
      const continued = top === undefined ? undefined : QUOTE_OF[top];

      if (continued) {
        // A string continued from the line above.
        stack.pop();
        i = this.string(i, continued);

        if (i < 0) break;

        continue;
      }

      if (top === -1) {
        i = this.templateText(i);
        continue;
      }

      if (top === -2) {
        // A block comment opened above.
        const end = line.indexOf('*/', i);

        if (end < 0) return true;

        stack.pop();
        i = end + 2;
        continue;
      }

      const c = line[i]!;
      const next = line[i + 1];

      // After a division that may have been a regex, a comment may be inside that regex
      // (`/\/\//`), and a quote or backtick after it real code.
      if (c === '/' && (next === '/' || next === '*') && this.divided && QUOTE.test(line.slice(i)))
        this.lost = true;

      if (c === '/' && next === '/') break;

      if (c === '/' && next === '*') {
        const end = line.indexOf('*/', i + 2);

        if (end < 0) {
          if (stack.length >= MAX_NESTING) return false;

          stack.push(-2);
          break;
        }

        i = end + 2;
        continue;
      }

      if (c === '"' || c === "'") {
        i = this.string(i + 1, c);

        if (i < 0) break;

        continue;
      }

      if (c === '`') {
        if (stack.length >= MAX_NESTING) {
          this.literals.push([i + 1, line.length]);

          return false;
        }

        stack.push(-1);
        this.text = i + 1;
        i++;
        continue;
      }

      if (top !== undefined && c === '{') stack[stack.length - 1] = top + 1;
      else if (top !== undefined && c === '}') {
        if (top === 0) {
          stack.pop();
          this.text = i + 1;
          i++;
          continue;
        }

        stack[stack.length - 1] = top - 1;
      }

      // After `<` a `/` closes a JSX tag (`</a>`), or starts a regex (`a < /'/`): a quote
      // or backtick before the next `/` makes that reading of the line a guess.
      if (c === '/' && this.prev === '<' && quoteBeforeNextSlash(line, i)) this.lost = true;

      // After a word, `)` or `]`, a `/` divides.
      if (c === '/' && this.prev !== '<') {
        const end = this.regexAt(i);

        if (end >= 0) {
          this.value();
          i = end + 1;
          continue;
        }
      }

      if (isWordChar(c)) {
        if (i === 0 || !isWordChar(line[i - 1]!)) this.wordStart = i;
      } else if (c !== ' ' && c !== '\t') this.wordStart = -1;

      if (c !== ' ' && c !== '\t') {
        this.before = this.prev;
        this.prev = c;
      }

      i++;
    }

    if (this.lost) return false;

    if (stack.at(-1) === -1 && this.text >= 0) this.literals.push([this.text, line.length]);

    return true;
  }
}

/**
 * The string and template literals of a line, skipping `//` and block comments and regex
 * literals (a `/` at the start, after an operator, a bracket or a keyword, never after `<`
 * as in `</a>`; one that isn't closed on the line was a division after all). Templates are
 * followed through their `${...}` expressions, nested templates included, and across lines,
 * as are strings continued by a trailing backslash: `start` is the nesting the line begins
 * in, and the result's `stack` the one it ends in. Where the reading can't be trusted past
 * the line (a string left open without a backslash, a `/` read as a division that would be
 * a regex holding a quote), `stack` is null. Linear in the line, with no string built along
 * the way.
 */
export function scanLiterals(line: string, start: TemplateStack = []): LiteralScan {
  const scanner = new LineScanner(line, start);
  const followed = scanner.run();

  return {
    literals: scanner.literals,
    stack: followed ? scanner.stack : null,
    ambiguous: scanner.ambiguous,
  };
}
