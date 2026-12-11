import type { Message, Part, PluralPart, PoundPart } from './message.types';

const POUND: PoundPart = Object.freeze({ k: 5 });
const NAME = /[\p{L}\p{N}_$.-]/u;
const PLURAL_CATEGORIES = new Set(['zero', 'one', 'two', 'few', 'many', 'other']);

/** A message that isn't valid ICU-lite: says where, and what was expected. */
export class MessageSyntaxError extends SyntaxError {
  constructor(
    message: string,
    readonly source: string,
    readonly offset: number,
  ) {
    super(`${message} at offset ${offset} in ${JSON.stringify(source)}`);
    this.name = 'MessageSyntaxError';
  }
}

/**
 * Compiles an ICU-lite message once: `{name}`, `{n, number[, style]}`, `{d, date|time[, style]}`,
 * `{n, plural|selectordinal, [offset:k] =0 {..} one {..} other {..}}` with `#`, and
 * `{x, select, a {..} other {..}}`. Apostrophes quote as in ICU: `''` is one `'`, and `'{'`
 * a literal brace. A message without placeholders compiles to itself.
 */
export function parseMessage(source: string): Message {
  // The common case: plain text, nothing to quote.
  if (!/[{}']/.test(source)) return source;

  const parser = new Parser(source);
  const parts = parser.parts(false, false);

  if (parser.i < source.length) parser.fail("Unexpected '}'");

  return parts.length === 1 && typeof parts[0] === 'string' ? parts[0] : parts;
}

class Parser {
  i = 0;

  constructor(readonly src: string) {}

  fail(message: string): never {
    throw new MessageSyntaxError(message, this.src, this.i);
  }

  /** Text and placeholders up to the end, or to the `}` closing a branch (`nested`). */
  parts(nested: boolean, plural: boolean): Part[] {
    const src = this.src;
    const out: Part[] = [];
    let text = '';

    while (this.i < src.length) {
      const c = src[this.i]!;

      if (c === '{') {
        if (text) out.push(text);

        text = '';
        out.push(this.placeholder(plural));
        continue;
      }

      if (c === '}') {
        if (!nested) this.fail("Unexpected '}'");

        break;
      }

      if (c === '#' && plural) {
        if (text) out.push(text);

        text = '';
        out.push(POUND);
        this.i++;
        continue;
      }

      if (c === "'") {
        const next = src[this.i + 1];

        if (next === "'") {
          text += "'";
          this.i += 2;
          continue;
        }

        if (next === '{' || next === '}' || (plural && next === '#')) {
          text += this.quoted();
          continue;
        }
      }

      text += c;
      this.i++;
    }

    if (text) out.push(text);

    return out;
  }

  /** `'...'`: literal text up to the closing apostrophe (`''` inside is one `'`). */
  private quoted(): string {
    const src = this.src;
    let text = '';

    this.i++;

    while (this.i < src.length) {
      if (src[this.i] === "'") {
        if (src[this.i + 1] === "'") {
          text += "'";
          this.i += 2;
          continue;
        }

        this.i++;

        return text;
      }

      text += src[this.i++];
    }

    return text;
  }

  private placeholder(plural: boolean): Part {
    this.i++; // {
    this.space();
    const name = this.name('an argument name');

    this.space();

    if (this.eat('}')) return { k: 0, name };

    this.expect(',');
    this.space();
    const type = this.name('a type');

    this.space();

    switch (type) {
      case 'number':
      case 'date':

      case 'time': {
        const style = this.eat(',') ? this.style() : undefined;

        this.expect('}');

        return type === 'number'
          ? { k: 1, name, style }
          : { k: 2, name, style, time: type === 'time' };
      }

      case 'plural':
      case 'selectordinal':
        this.expect(',');

        return this.plural(name, type === 'selectordinal');

      case 'select': {
        this.expect(',');
        const options: Record<string, Message> = Object.create(null);

        for (const [key, body] of this.branches(plural)) {
          if (Object.hasOwn(options, key)) this.fail(`Duplicate select selector "${key}"`);

          options[key] = body;
        }

        this.requireOther(options);

        return { k: 4, name, options };
      }

      default:
        return this.fail(`Unknown placeholder type "${type}"`);
    }
  }

  private plural(name: string, ordinal: boolean): PluralPart {
    this.space();
    let offset = 0;

    if (this.src.startsWith('offset:', this.i)) {
      this.i += 7;
      this.space();
      const start = this.i;

      while (/\d/.test(this.src[this.i] ?? '')) this.i++;

      if (start === this.i) this.fail('Expected a number after offset:');

      offset = Number(this.src.slice(start, this.i));

      if (!/\s/.test(this.src[this.i] ?? '')) this.fail('Expected a space after the offset');
    }

    let exact: Map<number, Message> | undefined;
    const options: Record<string, Message> = Object.create(null);

    for (const [key, body] of this.branches(true)) {
      if (key.startsWith('=')) {
        if (!/^=-?\d+(?:\.\d+)?$/.test(key)) this.fail(`Bad plural selector "${key}"`);

        const n = Number(key.slice(1));

        if (exact?.has(n)) this.fail(`Duplicate plural selector "${key}"`);

        (exact ??= new Map()).set(n, body);
      } else if (PLURAL_CATEGORIES.has(key)) {
        if (Object.hasOwn(options, key)) this.fail(`Duplicate plural selector "${key}"`);

        options[key] = body;
      } else this.fail(`Unknown plural category "${key}"`);
    }

    this.requireOther(options);

    return { k: 3, name, offset, ordinal, exact, options };
  }

  /** `key {body} key {body} ... }`: the branches of a plural or select, and its closing brace. */
  private *branches(plural: boolean): Generator<[string, Message]> {
    for (;;) {
      this.space();

      if (this.eat('}')) return;

      const start = this.i;

      while (this.i < this.src.length && !/[\s{}]/.test(this.src[this.i]!)) this.i++;

      const key = this.src.slice(start, this.i);

      if (!key) this.fail('Expected a selector');

      this.space();
      this.expect('{');
      const parts = this.parts(true, plural);

      this.expect('}');
      yield [key, parts.length === 1 && typeof parts[0] === 'string' ? parts[0] : parts];
    }
  }

  private requireOther(options: Record<string, Message>): void {
    if (!('other' in options)) this.fail('Missing the "other" branch');
  }

  private style(): string {
    const start = this.i;

    while (this.i < this.src.length && this.src[this.i] !== '}') this.i++;

    const style = this.src.slice(start, this.i).trim();

    if (!style) this.fail('Expected a style');

    return style;
  }

  private name(what: string): string {
    const start = this.i;

    while (this.i < this.src.length && NAME.test(this.src[this.i]!)) this.i++;

    if (start === this.i) this.fail(`Expected ${what}`);

    return this.src.slice(start, this.i);
  }

  private space(): void {
    while (this.i < this.src.length && /\s/.test(this.src[this.i]!)) this.i++;
  }

  private eat(c: string): boolean {
    if (this.src[this.i] !== c) return false;

    this.i++;

    return true;
  }

  private expect(c: string): void {
    if (!this.eat(c)) this.fail(`Expected '${c}'`);
  }
}
