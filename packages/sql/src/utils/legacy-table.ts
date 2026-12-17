import type { SQL } from 'bun';

/** What `checkLegacyTable()` looks for. */
export interface LegacyTableCheck {
  /** The 0.1.0 default name. */
  legacy: string;
  /** The current default name. */
  current: string;
  /** Who is asking, for the message (`postgresLockStore`). */
  owner: string;
  /**
   * Columns only the bunavel table has: a table with the old name but not these columns is the
   * app's own (an auth library's `sessions`), and is left alone. Internal constants, never input.
   */
  columns: readonly string[];
  /** How to keep the old table (`table: 'locks'`). */
  keep: string;
  /** How to name the new table explicitly, which skips this check (`table: 'bunavel_locks'`). */
  explicit: string;
  /** Appended to the message: what else a rename involves. */
  note?: string;
}

/**
 * True when `name` can be read on `sql` with `columns`. A permission error reads as absent:
 * this is a guard, not a check of the schema.
 */
async function readable(sql: SQL, name: string, columns: readonly string[]): Promise<boolean> {
  try {
    const adapter = (sql as { options?: { adapter?: string } }).options?.adapter;
    // Backticks on MySQL and SQLite: SQLite reads a double-quoted name that matches no column
    // as a string literal, so "id" would pass on any table.
    const q = adapter === 'postgres' || adapter === undefined ? '"' : '`';
    const list = columns.map((c) => (c === '1' ? c : `${q}${c}${q}`)).join(', ');

    await sql`select ${sql.unsafe(list)} from ${sql(name)} where 1 = 0`;

    return true;
  } catch {
    return false;
  }
}

/**
 * @internal Refuse to boot on a database that holds a table under its bunavel 0.1.0 default
 * name but not under the current `bunavel_` one. Without this check the store would create a
 * new, empty table and quietly stop using the old one: pending messages never sent, stored
 * keys forgotten, two instances of a rolling deploy holding one lock in two tables. Call it
 * only when the default name is in use.
 */
export async function checkLegacyTable(sql: SQL, check: LegacyTableCheck): Promise<void> {
  if (!(await readable(sql, check.legacy, check.columns))) return;

  if (await readable(sql, check.current, ['1'])) return;

  throw new Error(
    `${check.owner}: found the table "${check.legacy}" from bunavel 0.1.0 but no "${check.current}". ` +
      `bunavel's tables are now prefixed bunavel_. Keep using the old table with ` +
      `{ ${check.keep} }, or rename it to "${check.current}" before this deploy.` +
      (check.note ? ` ${check.note}` : '') +
      ` If "${check.legacy}" isn't bunavel's, set { ${check.explicit} } to skip this check.`,
  );
}
