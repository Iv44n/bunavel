/**
 * The text of a tagged-template query, for its span, written the way Bun.sql writes the
 * statement it sends to Postgres (checked against `statement.string` on Bun 1.4): each value
 * a placeholder followed by a space (`$1 `), a nested query in place, an `sql.unsafe()` one
 * as its text, an identifier (`sql('users')`) its quoted name, and a helper expanded by the
 * keyword before it, as Bun does (see helperMode()): `("id", "name") VALUES($1, $2) ` after
 * INSERT, `"name" = $1, "email" = $2 ` after SET, `($1, $2, $3) ` after IN. MySQL and
 * SQLite get `?` placeholders and backticks in the same shape (Bun doesn't expose what it
 * sends them). Values are never read, only counted (and checked for `undefined`); an
 * object's keys are read as column names.
 */
import type { SqlSpanTarget } from '../interfaces/sql-span-target.interface';
import { helperMode } from './helper-mode';

/** What a tagged call stands for. `args`: the tag's arguments, its strings first. */
type Piece =
  | { args: readonly unknown[] }
  | { name: string }
  | { text: string }
  | { helper: unknown; columns: readonly string[] };

const pieces = new WeakMap<object, Piece>();

/** A template literal's strings array (what a tag receives first). */
export function isTemplate(value: unknown): value is TemplateStringsArray {
  return Array.isArray(value) && Object.hasOwn(value, 'raw');
}

const isObject = (value: unknown): value is object =>
  (typeof value === 'object' || typeof value === 'function') && value !== null;

/** Records what `result`, returned by a tagged call with `args`, stands for in a statement. */
export function remember(result: unknown, args: readonly unknown[]): void {
  if (!isObject(result)) return;

  const first = args[0];

  if (isTemplate(first)) pieces.set(result, { args });
  else if (typeof first === 'string' && args.length === 1) pieces.set(result, { name: first });
  else
    pieces.set(result, {
      helper: first,
      columns: args.slice(1).filter((c): c is string => typeof c === 'string'),
    });
}

/** Records the text of an `sql.unsafe()` query, written as is where it is nested. */
export function rememberText(result: unknown, text: string): void {
  if (isObject(result)) pieces.set(result, { text });
}

/** The statement text of a query a tagged call returned, if it was remembered. */
export function statementOf(query: object, target: SqlSpanTarget): string | undefined {
  const piece = pieces.get(query);

  if (piece === undefined) return undefined;

  const out: string[] = [];

  write(piece, out, { n: 0, target, path: new Set() });

  return out.join('');
}

interface Writing {
  /** Placeholders written so far. */
  n: number;
  target: SqlSpanTarget;
  /** The templates being written: a cycle guard for the current path only. */
  path: Set<Piece>;
}

/**
 * A name quoted as the database quotes names (backticks on MySQL, MariaDB and SQLite), each
 * dotted part on its own as Bun does: `t.id` reads `"t"."id"`.
 */
function quoteName(name: string, system: string): string {
  const q = system === 'postgresql' ? '"' : '`';

  return `${q}${name.replaceAll(q, q + q).replaceAll('.', `${q}.${q}`)}${q}`;
}

function placeholder(w: Writing): string {
  w.n++;

  return w.target.numbered ? `$${w.n}` : '?';
}

/**
 * A helper (`sql(user)`, `sql(users, 'id')`, `sql([1, 2])`) expanded as Bun expands it, in
 * the mode the keyword before it gives (see helperMode()). A column no row defines is left
 * out; an undefined cell in a column another row defines is a parameter (NULL), as in Bun.
 */
function writeHelper(helper: unknown, columns: readonly string[], out: string[], w: Writing): void {
  const mode = helperMode(out.join(''));
  const rows = Array.isArray(helper) ? helper : [helper];
  const first = rows[0];
  const objects = isObject(first) && !(first instanceof Date) && !ArrayBuffer.isView(first);
  const list = (n: number) => Array.from({ length: n }, () => placeholder(w)).join(', ');
  const quote = (c: string) => quoteName(c, w.target.system);

  if (objects && mode !== 'list') {
    const named = columns.length > 0 ? columns : Object.keys(first);
    const cell = (row: unknown, c: string) => (row as Record<string, unknown>)[c];

    if (mode === 'insert') {
      const cols = named.filter((c) => rows.some((row) => cell(row, c) !== undefined));

      out.push(`(${cols.map(quote).join(', ')}) VALUES`);
      out.push(rows.map(() => `(${list(cols.length)})`).join(','), ' ');
    } else {
      const cols = named.filter((c) => cell(first, c) !== undefined);

      out.push(mode === 'update' ? ' SET ' : '');
      out.push(cols.map((c) => `${quote(c)} = ${placeholder(w)}`).join(', '), ' ');
    }

    return;
  }

  // A list: of values, or of one column of objects.
  out.push(`(${list(objects && !Array.isArray(helper) ? 1 : rows.length)}) `);
}

function write(piece: Piece, out: string[], w: Writing): void {
  if ('name' in piece) {
    out.push(quoteName(piece.name, w.target.system));

    return;
  }

  if ('text' in piece) {
    out.push(piece.text);

    return;
  }

  if ('helper' in piece) {
    writeHelper(piece.helper, piece.columns, out, w);

    return;
  }

  w.path.add(piece);

  const strings = piece.args[0] as readonly string[];

  for (let i = 0; i < strings.length; i++) {
    out.push(strings[i]!);

    if (i + 1 >= piece.args.length) continue;

    const value = piece.args[i + 1];
    const nested = isObject(value) ? pieces.get(value) : undefined;

    if (nested !== undefined && !w.path.has(nested)) write(nested, out, w);
    else out.push(`${placeholder(w)} `);
  }

  // Only the current path guards: a fragment used twice is written twice.
  w.path.delete(piece);
}
