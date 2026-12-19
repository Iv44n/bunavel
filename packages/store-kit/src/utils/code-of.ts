/** An error's `code` (`ERR_POSTGRES_*`, `ERR_MYSQL_*`, or SQLite's `SQLITE_*`), or ''. */
export function codeOf(error: unknown): string {
  const e = error as { code?: unknown } | null;

  return typeof e?.code === 'string' ? e.code : '';
}
