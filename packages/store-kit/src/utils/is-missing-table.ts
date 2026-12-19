/** A "table doesn't exist" error from Postgres, MySQL/MariaDB or SQLite. */
export function isMissingTable(error: unknown): boolean {
  const e = error as { errno?: unknown; code?: unknown; message?: unknown } | null;

  return (
    e?.errno === '42P01' ||
    e?.errno === 1146 ||
    e?.code === 'ER_NO_SUCH_TABLE' ||
    /no such table/i.test(String(e?.message ?? ''))
  );
}
