import type { SQL } from 'bun';

/**
 * SQLite: another process writing the same file fails statements with SQLITE_BUSY at once unless
 * a busy timeout is set. Sets one of 5 s unless the app chose its own.
 */
export async function ensureBusyTimeout(sql: SQL): Promise<void> {
  const [row] = await sql<Array<{ timeout: number }>>`pragma busy_timeout`;

  if (!row || Number(row.timeout) === 0) await sql`pragma busy_timeout = 5000`;
}
