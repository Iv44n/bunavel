import type { ModuleArray } from '../interfaces/schematic.interface';
import { addImport, bindingOf } from './imports';
import { matching, ScanError, splitTopLevel, tokenize, type Token } from './ts-scanner';

export type RegisterResult =
  { ok: true; content: string; changed: boolean } | { ok: false; reason: string };

export interface RegisterRequest {
  className: string;
  /** Module specifier for the import: `./cats/cats.controller`. */
  importPath: string;
  array: ModuleArray;
}

interface Edit {
  at: number;
  text: string;
}

const applyEdits = (src: string, edits: Edit[]) =>
  [...edits]
    .sort((a, b) => b.at - a.at)
    .reduce((s, e) => s.slice(0, e.at) + e.text + s.slice(e.at), src);

/** The whitespace at the start of the line containing `pos`. */
function indentOf(src: string, pos: number): string {
  const lineStart = src.lastIndexOf('\n', pos - 1) + 1;

  return /^[ \t]*/.exec(src.slice(lineStart))![0];
}

/** The end of `pos`'s line if only whitespace and comments follow it there, else `pos`. */
function endOfTrailingTrivia(src: string, tokens: Token[], pos: number): number {
  const lineEnd = src.indexOf('\n', pos);
  const stop = lineEnd < 0 ? src.length : lineEnd;
  const between = tokens.filter((t) => t.start >= pos && t.start < stop);

  if (between.some((t) => t.kind !== 'comment' || t.text.startsWith('/*'))) return pos;

  return stop;
}

/** The step of indentation used inside a multi-line literal: the difference to its closer's line. */
function innerIndent(src: string, open: Token, close: Token): string {
  const outer = indentOf(src, close.start);
  const firstNewline = src.indexOf('\n', open.end);

  if (firstNewline >= 0 && firstNewline < close.start) {
    const inner = /^[ \t]*/.exec(src.slice(firstNewline + 1))![0];

    if (inner.length > outer.length) return inner;
  }

  return outer + '  ';
}

/**
 * Appends `item` to the bracketed list `open..close` (array elements or object properties),
 * keeping its style: single-line lists get `, item`; multi-line ones a new line with the same
 * indentation, after any comment that ends the last line, and a trailing comma if they use one.
 */
function appendToList(
  src: string,
  tokens: Token[],
  open: number,
  close: number,
  item: string,
): Edit[] {
  const o = tokens[open]!;
  const cl = tokens[close]!;
  const { parts, trailingComma } = splitTopLevel(tokens, open, close);
  const multiline = src.slice(o.end, cl.start).includes('\n');

  if (parts.length === 0) {
    if (!multiline) return [{ at: o.end, text: o.text === '{' ? ` ${item} ` : item }];

    const indent = innerIndent(src, o, cl);

    return [{ at: o.end, text: `\n${indent}${item},` }];
  }

  const last = parts.at(-1)!;
  const lastEnd = tokens[last.at(-1)!]!.end;

  if (!multiline) {
    if (trailingComma) {
      const comma = tokens.findIndex((t, k) => k > last.at(-1)! && t.text === ',');

      return [{ at: tokens[comma]!.end, text: ` ${item},` }];
    }

    return [{ at: lastEnd, text: `, ${item}` }];
  }

  const indent = indentOf(src, tokens[last[0]!]!.start);
  const edits: Edit[] = [];
  let after = lastEnd;

  if (trailingComma) {
    const comma = tokens.findIndex((t, k) => k > last.at(-1)! && t.text === ',');

    after = tokens[comma]!.end;
  } else {
    edits.push({ at: lastEnd, text: ',' });
  }

  const at = endOfTrailingTrivia(src, tokens, after);
  // A list closed on the same line as its last element: `[\n  A, B]`.
  const closerOnLine =
    src.slice(at, cl.start).trim() === '' && !src.slice(after, cl.start).includes('\n');
  const text = `${closerOnLine ? ' ' : `\n${indent}`}${item}${trailingComma ? ',' : ''}`;

  // The comma and the new line land at the same offset: one edit keeps their order.
  if (edits.length && at === lastEnd) return [{ at, text: `,${text}` }];

  edits.push({ at, text });

  return edits;
}

/** Finds the single `@Module(` in the file. */
function findModuleCall(tokens: Token[]): number | string {
  const calls: number[] = [];

  for (let k = 1; k < tokens.length - 1; k++) {
    const t = tokens[k]!;

    if (
      t.kind === 'ident' &&
      t.text === 'Module' &&
      tokens[k - 1]!.text === '@' &&
      tokens[k + 1]!.text === '('
    ) {
      calls.push(k + 1);
    }
  }

  if (calls.length === 0) return 'no @Module() decorator found';

  if (calls.length > 1) return 'more than one @Module() in the file';

  return calls[0]!;
}

/**
 * Adds `className` to the module's `array` and imports it. Never guesses: unsafe input fails.
 * A BOM and a shebang line stay first, and CRLF line endings are kept.
 */
export function addToModule(original: string, req: RegisterRequest): RegisterResult {
  const bom = original.startsWith('\uFEFF') ? '\uFEFF' : '';
  let body = original.slice(bom.length);
  const shebangEnd = body.startsWith('#!') ? body.indexOf('\n') + 1 || body.length : 0;
  const shebang = body.slice(0, shebangEnd);

  body = body.slice(shebangEnd);
  const crlf = body.includes('\r\n');

  if (crlf) body = body.replaceAll('\r\n', '\n');

  const result = editModule(body, req);

  if (!result.ok || !result.changed) return result.ok ? { ...result, content: original } : result;

  const content = crlf ? result.content.replaceAll('\n', '\r\n') : result.content;

  return { ok: true, changed: true, content: bom + shebang + content };
}

function editModule(source: string, req: RegisterRequest): RegisterResult {
  let tokens: Token[];

  try {
    tokens = tokenize(source);
  } catch (error) {
    return { ok: false, reason: `couldn't read the file (${(error as Error).message})` };
  }

  try {
    const call = findModuleCall(tokens);

    if (typeof call === 'string') return { ok: false, reason: call };

    const callClose = matching(tokens, call);

    const sig = (k: number) => {
      while (k < tokens.length && tokens[k]!.kind === 'comment') k++;

      return k;
    };

    const argStart = sig(call + 1);
    const prop = `${req.array}: [${req.className}]`;
    let edits: Edit[];
    let listed = false;

    if (argStart === callClose) {
      edits = [{ at: tokens[call]!.end, text: `{ ${prop} }` }];
    } else if (tokens[argStart]!.text === '{') {
      const objClose = matching(tokens, argStart);

      if (sig(objClose + 1) !== callClose && tokens[sig(objClose + 1)]!.text !== ',') {
        return { ok: false, reason: '@Module() argument is not a plain object literal' };
      }

      const found = findProperty(tokens, argStart, objClose, req.array);

      if (found === 'unsafe') {
        return { ok: false, reason: `"${req.array}" isn't a plain array literal` };
      }

      if (found === undefined) {
        edits = appendToList(source, tokens, argStart, objClose, prop);
      } else {
        const { parts } = splitTopLevel(tokens, found.open, found.close);
        const present = parts.some((p) => p.length === 1 && tokens[p[0]!]!.text === req.className);

        // Already listed means registered, whatever the name is bound to.
        listed = present;
        edits = present ? [] : appendToList(source, tokens, found.open, found.close, req.className);
      }
    } else {
      return { ok: false, reason: '@Module() argument is not an object literal' };
    }

    const bound = bindingOf(source, req.className, req.importPath);

    if (typeof bound === 'object') {
      if (listed) return { ok: true, content: source, changed: false };

      return { ok: false, reason: `${bound.conflict}, so it can't be imported here` };
    }

    const registered = applyEdits(source, edits);
    const content = addImport(registered, req.className, req.importPath);

    if (content === source) return { ok: true, content, changed: false };

    // A safety net: the edited file must still be valid TypeScript.
    try {
      new Bun.Transpiler({ loader: 'ts' }).transformSync(content);
    } catch (error) {
      return { ok: false, reason: `the edit produced invalid code (${(error as Error).message})` };
    }

    return { ok: true, content, changed: true };
  } catch (error) {
    if (error instanceof ScanError) return { ok: false, reason: error.message };

    throw error;
  }
}

/**
 * Looks for `key: [...]` among the object's top-level properties. Returns the array's bracket
 * tokens, undefined when the key is absent, or 'unsafe' when the key exists but its value is
 * anything other than a bare array literal (an identifier, a call, a spread, a shorthand).
 */
function findProperty(tokens: Token[], open: number, close: number, key: string) {
  const { parts } = splitTopLevel(tokens, open, close);

  for (const part of parts) {
    const first = tokens[part[0]!]!;
    const name = first.kind === 'string' ? first.text.slice(1, -1) : first.text;

    if (first.text === '.') return 'unsafe' as const; // a spread (`...shared`) could hold the key

    if (first.text === '[') return 'unsafe' as const; // a computed key could be the key

    // A getter, setter or method named after the key: `get providers() {...}`.
    const second = tokens[part[1] ?? -1];

    if (['get', 'set', 'async'].includes(first.text) && second) {
      const named = second.kind === 'string' ? second.text.slice(1, -1) : second.text;

      if (named === key || second.text === '[') return 'unsafe' as const;
    }

    if (name !== key) continue;

    if (part.length === 1) return 'unsafe' as const; // shorthand `{ imports }`

    const colon = tokens[part[1]!]!;
    const valueOpen = part[2];

    if (colon.text !== ':' || valueOpen === undefined || tokens[valueOpen]!.text !== '[')
      return 'unsafe' as const;

    const valueClose = matching(tokens, valueOpen);

    if (part.at(-1) !== valueClose) return 'unsafe' as const; // `[...].concat(x)`, `[] as X`

    return { open: valueOpen, close: valueClose };
  }

  return undefined;
}
