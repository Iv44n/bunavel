/*
 * Bun.sql sends a string bound to a parameter the server types as `json` or `jsonb` as a JSON
 * string, where `pg` sends it as text for Postgres to parse. Raw queries pass JSON as text
 * with a cast (`${JSON.stringify(value)}::jsonb`), so `castJsonText()` makes such a cast on a
 * string parameter (or a string array, for `jsonb[]`) go through `text`, and Postgres parses
 * it as it would from `pg`. These spellings are recognized, in any case and spacing:
 *
 *   $1::jsonb   $1::json   $1::jsonb[]   $1::"jsonb"   $1::pg_catalog.jsonb
 *   CAST($1 AS jsonb)   CAST($1 AS json[])   CAST($1 AS pg_catalog."jsonb")
 *
 * String literals ('...', E'...', $tag$...$tag$), quoted identifiers and comments are left as
 * they are. A type Postgres infers from context (`jsonb_typeof($1)`, a JSON column) isn't
 * seen, nor is a parameter's bare use next to a cast one.
 */

const TYPE = String.raw`(?:pg_catalog\s*\.\s*)?(?:jsonb|json|"jsonb"|"json")(?![\w$"])(\s*\[\s*\])?`;
const COLON_CAST = new RegExp(String.raw`\$(\d+)(?=\s*::\s*${TYPE})`, 'iy');
const FUNC_CAST = new RegExp(String.raw`cast\s*\(\s*\$(\d+)(?=\s+as\s+${TYPE}\s*\))`, 'iy');
const DOLLAR_TAG = /\$([A-Za-z_\u0080-￿][\w\u0080-￿]*)?\$/y;
const WORD = /[\w$]/;

/** Where the quoted region (or comment) starting at `i` ends, or `i` when none starts there. */
function skipQuoted(sql: string, i: number): number {
  const c = sql[i];
  const next = sql[i + 1];

  if (c === "'") {
    const escapes = /[eE]/.test(sql[i - 1] ?? '') && !WORD.test(sql[i - 2] ?? '');

    for (let j = i + 1; j < sql.length; j++) {
      if (escapes && sql[j] === '\\') j++;
      else if (sql[j] === "'") {
        if (sql[j + 1] !== "'") return j + 1;

        j++;
      }
    }

    return sql.length;
  }

  if (c === '"') {
    for (let j = i + 1; j < sql.length; j++)
      if (sql[j] === '"') {
        if (sql[j + 1] !== '"') return j + 1;

        j++;
      }

    return sql.length;
  }

  if (c === '-' && next === '-') {
    const end = sql.indexOf('\n', i);

    return end === -1 ? sql.length : end + 1;
  }

  if (c === '/' && next === '*') {
    let depth = 0;

    for (let j = i; j < sql.length; j++) {
      if (sql[j] === '/' && sql[j + 1] === '*') {
        depth++;
        j++;
      } else if (sql[j] === '*' && sql[j + 1] === '/') {
        j++;

        if (--depth === 0) return j + 1;
      }
    }

    return sql.length;
  }

  if (c === '$' && !WORD.test(sql[i - 1] ?? '')) {
    DOLLAR_TAG.lastIndex = i;
    const tag = DOLLAR_TAG.exec(sql);

    if (tag) {
      const end = sql.indexOf(tag[0], i + tag[0].length);

      return end === -1 ? sql.length : end + tag[0].length;
    }
  }

  return i;
}

/** Whether the argument is JSON text Postgres should parse: a string, or strings for `[]`. */
function isText(arg: unknown, list: boolean): boolean {
  return list
    ? Array.isArray(arg) && arg.every((v) => v === null || typeof v === 'string')
    : typeof arg === 'string';
}

/** The query with each recognized JSON cast of a text argument routed through `text`. */
export function castJsonText(sql: string, args: unknown[]): string {
  if (!/json/i.test(sql)) return sql;

  let out = '';
  let from = 0;

  for (let i = 0; i < sql.length;) {
    const skipped = skipQuoted(sql, i);

    if (skipped !== i) {
      i = skipped;
      continue;
    }

    const prev = sql[i - 1] ?? '';
    const pattern = WORD.test(prev) ? undefined : sql[i] === '$' ? COLON_CAST : FUNC_CAST;

    if (pattern) pattern.lastIndex = i;

    const m = pattern?.exec(sql);

    if (!m) {
      i++;
      continue;
    }

    const n = m[1]!;
    const list = m[2] !== undefined;
    const end = i + m[0].length; // just after `$n`

    if (isText(args[Number(n) - 1], list)) {
      out += sql.slice(from, end) + (list ? '::text[]' : '::text');
      from = end;
    }

    i = end;
  }

  return out + sql.slice(from);
}
