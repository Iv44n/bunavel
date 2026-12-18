import { dialectOf, scanSql } from './sql-scanner';

/** Statements whose first target follows FROM. */
const FROM_TARGET = new Set(['SELECT', 'DELETE']);
/** Statements whose first target follows INTO. */
const INTO_TARGET = new Set(['INSERT', 'REPLACE', 'MERGE']);
/** Statements whose target is the next name. */
const NEXT_TARGET = new Set(['UPDATE', 'TRUNCATE']);

const MAX_SUMMARY = 255;

/** Words between an operation and its target that aren't the target. */
const SKIPPED_BEFORE_TARGET = new Set([
  'ONLY',
  'TABLE',
  'OR',
  'IGNORE',
  'REPLACE',
  'ROLLBACK',
  'ABORT',
  'FAIL',
]);

/**
 * `text` with its literals (strings, numbers, dollar-quoted bodies) replaced by `?` and its
 * comments removed: what `db.query.text` records by default. Names, keywords and placeholders
 * stay as they are; on SQLite a double-quoted word is replaced too, since SQLite may read it
 * as a string. On a system bunavel doesn't know, everything from the first construct it can't
 * classify is replaced by one `?` (it fails closed). One pass, linear in the length of the text.
 */
export function sanitizeSql(text: string, system?: string): string {
  const parts: string[] = [];
  let from = 0;

  scanSql(text, dialectOf(system), (token, start, end) => {
    if (token !== 'string' && token !== 'number' && token !== 'comment' && token !== 'unclassified')
      return;

    parts.push(text.slice(from, start));

    if (token !== 'comment') parts.push('?');

    from = end;
  });

  if (from === 0) return text;

  parts.push(text.slice(from));

  return parts.join('');
}

/** A quoted name without its quotes: `"public"."users"` reads `public.users`. */
const unquote = (name: string): string => name.replace(/["`[\]]/g, '');

/**
 * A low-cardinality summary of a statement for `db.query.summary` and the span name: its
 * first operation and, where one is found, its first target (`SELECT users`,
 * `INSERT orders`, `BEGIN`). Undefined when the text starts with no keyword.
 */
export function summarizeSql(text: string, system?: string): string | undefined {
  let operation: string | undefined;
  let target: string | undefined;
  /** What the next name is: the target, after FROM/INTO/the operation, else nothing. */
  let expecting = false;
  /** A name being read: words and quoted names joined by dots (`public.users`). */
  let reading = '';
  let depth = 0;

  const dialect = dialectOf(system);

  scanSql(text, dialect, (scanned, start, end) => {
    const value = text.slice(start, end);
    // SQLite's (or an unknown system's) double quotes read as a string in the text, redacted
    // there, but a summary takes them as quoting a name.
    const token =
      scanned === 'string' &&
      (dialect === 'sqlite' || dialect === 'unknown') &&
      value.startsWith('"')
        ? 'name'
        : scanned;

    if (reading) {
      if (value === '.' || ((token === 'word' || token === 'name') && reading.endsWith('.'))) {
        reading += value;

        return true;
      }

      target = unquote(reading);

      return false;
    }

    if (token === 'comment' || (token === 'other' && /\s/.test(value))) return true;

    if (operation === undefined) {
      if (token !== 'word') return false;

      operation = value.toUpperCase();
      expecting = NEXT_TARGET.has(operation);

      return FROM_TARGET.has(operation) || INTO_TARGET.has(operation) || expecting;
    }

    if (expecting) {
      if (token === 'word' || token === 'name') {
        const upper = value.toUpperCase();

        // UPDATE ONLY t, TRUNCATE TABLE t, DELETE FROM ONLY t, SQLite's UPDATE OR IGNORE t.
        if (token === 'word' && SKIPPED_BEFORE_TARGET.has(upper)) return true;

        reading = value;

        return true;
      }

      // A subquery or anything else: no target to name.
      return false;
    }

    if (token === 'other' && value === '(') depth++;
    else if (token === 'other' && value === ')') depth = Math.max(0, depth - 1);
    else if (depth === 0 && token === 'word') {
      const upper = value.toUpperCase();

      if (
        (upper === 'FROM' && FROM_TARGET.has(operation)) ||
        (upper === 'INTO' && INTO_TARGET.has(operation))
      )
        expecting = true;
    }

    return true;
  });

  if (reading && target === undefined) target = unquote(reading);

  if (operation === undefined) return undefined;

  const summary = target ? `${operation} ${target}` : operation;

  return summary.length > MAX_SUMMARY ? summary.slice(0, MAX_SUMMARY) : summary;
}
