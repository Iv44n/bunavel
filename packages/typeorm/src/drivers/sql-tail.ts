/*
 * bun:sqlite's `prepare()` compiles the first statement of a string and silently drops the
 * rest; better-sqlite3 refuses such a string. `hasTail()` finds a second statement, skipping
 * string literals, quoted identifiers ("...", `...`, [...]) and comments, and treating a
 * `CREATE TRIGGER ... BEGIN ...; ... END` body as one statement, as SQLite does.
 */

const TRIGGER = /^\s*create\s+(?:temp\s+|temporary\s+)?trigger\b/i;

/** Where the quoted region or comment starting at `i` ends, or `i` when none starts there. */
function skip(sql: string, i: number): number {
  const c = sql[i];

  if (c === "'" || c === '"' || c === '`') {
    for (let j = i + 1; j < sql.length; j++)
      if (sql[j] === c) {
        if (sql[j + 1] !== c) return j + 1;

        j++;
      }

    return sql.length;
  }

  if (c === '[') {
    const end = sql.indexOf(']', i);

    return end === -1 ? sql.length : end + 1;
  }

  if (c === '-' && sql[i + 1] === '-') {
    const end = sql.indexOf('\n', i);

    return end === -1 ? sql.length : end + 1;
  }

  if (c === '/' && sql[i + 1] === '*') {
    const end = sql.indexOf('*/', i + 2);

    return end === -1 ? sql.length : end + 2;
  }

  return i;
}

/** The index of the next character that isn't whitespace or a comment, from `i`. */
function nextToken(sql: string, i: number): number {
  for (let j = i; j < sql.length;) {
    if (/\s/.test(sql[j]!)) j++;
    else if ((sql[j] === '-' && sql[j + 1] === '-') || (sql[j] === '/' && sql[j + 1] === '*'))
      j = skip(sql, j);
    else return j;
  }

  return sql.length;
}

/** Past whitespace, comments and empty statements (bare `;`), from `i`. */
function skipEmpty(sql: string, i: number): number {
  let j = nextToken(sql, i);

  while (sql[j] === ';') j = nextToken(sql, j + 1);

  return j;
}

const isEnd = (sql: string, i: number) =>
  /^end\b/i.test(sql.slice(i, i + 4)) && !/\w/.test(sql[i + 3] ?? '') ? i + 3 : -1;

/** Whether `sql` holds more than one statement. */
export function hasTail(sql: string): boolean {
  if (!sql.includes(';')) return false;

  const trigger = TRIGGER.test(sql.slice(nextToken(sql, 0)));

  for (let i = 0; i < sql.length;) {
    const skipped = skip(sql, i);

    if (skipped !== i) {
      i = skipped;
      continue;
    }

    if (sql[i] !== ';') {
      i++;
      continue;
    }

    let next = skipEmpty(sql, i + 1);

    if (trigger) {
      // Inside the body, `;` ends a statement of the trigger; the trigger ends at `; END`.
      const end = isEnd(sql, next);

      if (end === -1) {
        i = next;
        continue;
      }

      next = skipEmpty(sql, end);
    }

    return next < sql.length;
  }

  return false;
}
