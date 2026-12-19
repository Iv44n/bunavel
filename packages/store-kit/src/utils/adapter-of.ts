import type { SQL } from 'bun';

/**
 * The adapter a Bun SQL client was opened with (`postgres`, `mysql`, `mariadb`, `sqlite`), from
 * the URL or options it was given; undefined when the client doesn't say.
 */
export function adapterOf(sql: SQL): string | undefined {
  return (sql as { options?: { adapter?: string } }).options?.adapter;
}
