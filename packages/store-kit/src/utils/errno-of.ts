/**
 * A MySQL or SQLite error's number (`errno`), or -1. Postgres errors carry their SQLSTATE there,
 * as a string.
 */
export function errnoOf(error: unknown): number {
  const e = error as { errno?: unknown } | null;

  return typeof e?.errno === 'number' ? e.errno : -1;
}
