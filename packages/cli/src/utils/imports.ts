import { relative, dirname, sep } from 'node:path';
import { matching, splitTopLevel, tokenize, type Token } from './ts-scanner';

/** One name an import statement brings into scope. */
export interface ImportBinding {
  /** The local name (`B` in `import { A as B }`). */
  local: string;
  /** The exported name: `A` in `{ A as B }`, `default` or `*`. */
  imported: string;
  typeOnly: boolean;
}

interface ImportStatement {
  start: number;
  end: number;
  specifier: string;
  quote: string;
  semicolon: boolean;
  typeOnly: boolean;
  /** Token indexes of `{` and `}` for named imports. */
  braces?: [number, number];
  bindings: ImportBinding[];
}

/** `{ A, type B, C as D }` → bindings. */
function namedBindings(tokens: Token[], open: number, close: number, typeOnly: boolean) {
  const out: ImportBinding[] = [];

  for (const part of splitTopLevel(tokens, open, close).parts) {
    let words = part.map((k) => tokens[k]!.text);
    let partType = typeOnly;

    // `type X`, `type X as Y` (but `type as y` imports a binding named "type").
    if (words[0] === 'type' && words.length > 1 && !(words.length === 3 && words[1] === 'as')) {
      partType = true;
      words = words.slice(1);
    }

    const imported = words[0]!;

    out.push({ imported, local: words[1] === 'as' ? words[2]! : imported, typeOnly: partType });
  }

  return out;
}

/** The import clause between `import` and `from`: default, namespace and named bindings. */
function clauseBindings(tokens: Token[], from: number, to: number, typeOnly: boolean) {
  const out: ImportBinding[] = [];

  for (let j = from; j < to; j++) {
    const t = tokens[j]!;

    if (t.text === '{') {
      const close = matching(tokens, j);

      out.push(...namedBindings(tokens, j, close, typeOnly));
      j = close;
    } else if (t.text === '*' && tokens[j + 1]?.text === 'as') {
      out.push({ imported: '*', local: tokens[j + 2]!.text, typeOnly });
      j += 2;
    } else if (t.kind === 'ident' && t.text !== 'from') {
      out.push({ imported: 'default', local: t.text, typeOnly });
    }
  }

  return out;
}

/**
 * The file's top-level import declarations, in order. `import x = require()` is left out (it's
 * a declaration, not a place to add imports after); an import attribute (`with { type: 'json' }`)
 * is part of its statement.
 */
export function findImports(tokens: Token[]): ImportStatement[] {
  const out: ImportStatement[] = [];
  let depth = 0;

  for (let k = 0; k < tokens.length; k++) {
    const t = tokens[k]!;

    if (t.kind === 'punct' && '([{'.includes(t.text)) depth++;
    else if (t.kind === 'punct' && ')]}'.includes(t.text)) depth--;

    if (depth !== 0 || t.kind !== 'ident' || t.text !== 'import') continue;

    if (tokens[k - 1]?.text === '.') continue; // `x.import`

    const next = tokens[k + 1];

    if (!next || next.text === '(' || next.text === '.') continue;

    let j = k + 1;
    let braces: [number, number] | undefined;
    let equals = false;

    while (j < tokens.length && tokens[j]!.kind !== 'string') {
      const tj = tokens[j]!;

      if (tj.text === '{') {
        const close = matching(tokens, j);

        braces = [j, close];
        j = close;
      } else if (tj.text === '=' || tj.text === ';') {
        equals = true;
        break;
      }

      j++;
    }

    if (equals) continue;

    const spec = tokens[j];

    if (!spec) break;

    const typeOnly =
      next.text === 'type' && tokens[k + 2]?.text !== 'from' && tokens[k + 2]?.text !== ',';
    let last = j;
    const attr = tokens[j + 1];

    if (attr && (attr.text === 'with' || attr.text === 'assert') && tokens[j + 2]?.text === '{') {
      last = matching(tokens, j + 2);
    }

    const semi = tokens[last + 1]?.text === ';';

    out.push({
      start: t.start,
      end: semi ? tokens[last + 1]!.end : tokens[last]!.end,
      specifier: spec.text.slice(1, -1),
      quote: spec.text[0]!,
      semicolon: semi,
      typeOnly,
      braces,
      bindings: clauseBindings(tokens, typeOnly ? k + 2 : k + 1, j, typeOnly),
    });
    k = last;
  }

  return out;
}

const DECLARATION = new Set(['class', 'function', 'const', 'let', 'var', 'enum', 'interface']);

/** Names declared at the top level (`class X`, `const X`, `type X =`...), other than imports. */
export function topLevelDeclarations(tokens: Token[]): Set<string> {
  const names = new Set<string>();
  let depth = 0;

  for (let k = 0; k < tokens.length - 1; k++) {
    const t = tokens[k]!;

    if (t.kind === 'punct' && '([{'.includes(t.text)) depth++;
    else if (t.kind === 'punct' && ')]}'.includes(t.text)) depth--;

    if (depth !== 0 || t.kind !== 'ident') continue;

    const name = tokens[k + 1]!;

    if (name.kind !== 'ident') continue;

    if (DECLARATION.has(t.text) || (t.text === 'import' && tokens[k + 2]?.text === '=')) {
      names.add(name.text);
    } else if (t.text === 'type' && ['=', '<'].includes(tokens[k + 2]?.text ?? '')) {
      names.add(name.text);
    }
  }

  return names;
}

const sameModule = (a: string, b: string) =>
  a.replace(/\.(ts|tsx|js|mjs)$/, '') === b.replace(/\.(ts|tsx|js|mjs)$/, '');

/**
 * How `name` is already bound in the file: 'free' (not at all), 'imported' (a value import of
 * that export from `specifier`), or a reason it is bound to something else.
 */
export function bindingOf(
  src: string,
  name: string,
  specifier: string,
): 'free' | 'imported' | { conflict: string } {
  const tokens = tokenize(src);

  for (const stmt of findImports(tokens)) {
    const b = stmt.bindings.find((x) => x.local === name);

    if (!b) continue;

    if (b.typeOnly) return { conflict: `${name} is imported type-only` };

    if (b.imported !== name || !sameModule(stmt.specifier, specifier)) {
      const what = b.imported === name ? name : b.imported === '*' ? '* as' : b.imported;

      return { conflict: `${name} is already imported (${what}) from '${stmt.specifier}'` };
    }

    return 'imported';
  }

  if (topLevelDeclarations(tokens).has(name)) {
    return { conflict: `${name} is already declared in this file` };
  }

  return 'free';
}

/**
 * Imports `name` from `specifier` unless the file already binds that name. Joins an existing
 * single-line named import of the same module; otherwise adds a line after the last import,
 * matching its quotes and semicolons.
 */
export function addImport(src: string, name: string, specifier: string): string {
  const tokens = tokenize(src);
  const imports = findImports(tokens);

  if (imports.some((i) => i.bindings.some((b) => b.local === name))) return src;

  const same = imports.find((i) => i.specifier === specifier && i.braces && !i.typeOnly);

  if (same?.braces) {
    const [open, close] = same.braces;
    const o = tokens[open]!;
    const cl = tokens[close]!;

    if (!src.slice(o.end, cl.start).includes('\n')) {
      const { parts, trailingComma } = splitTopLevel(tokens, open, close);

      if (parts.length === 0) {
        // `{}` or `{ /* comment */ }`: the name goes first, a comment stays.
        const inner = src.slice(o.end, cl.start);

        if (inner.trim() === '') return src.slice(0, o.end) + ` ${name} ` + src.slice(cl.start);

        return src.slice(0, o.end) + ` ${name}` + src.slice(o.end);
      }

      const lastEnd = tokens[parts.at(-1)!.at(-1)!]!.end;
      const text = trailingComma ? ` ${name},` : `, ${name}`;
      const at = trailingComma ? src.indexOf(',', lastEnd) + 1 : lastEnd;

      return src.slice(0, at) + text + src.slice(at);
    }
  }

  const last = imports.at(-1);
  const quote = last?.quote ?? "'";
  const semi = last ? (last.semicolon ? ';' : '') : ';';
  const line = `import { ${name} } from ${quote}${specifier}${quote}${semi}`;

  if (!last) {
    // After a shebang, which must stay on the first line.
    const shebang = src.startsWith('#!') ? src.indexOf('\n') + 1 : 0;

    if (shebang > 0) return `${src.slice(0, shebang)}${line}\n\n${src.slice(shebang)}`;

    return `${line}\n\n${src}`;
  }

  return src.slice(0, last.end) + '\n' + line + src.slice(last.end);
}

/** `./cats/cats.controller` from the module's file to the class's file (extension dropped). */
export function importPath(fromFile: string, toFile: string): string {
  const rel = relative(dirname(fromFile), toFile)
    .split(sep)
    .join('/')
    .replace(/\.tsx?$/, '');

  return rel.startsWith('.') ? rel : `./${rel}`;
}
