import type { SQL } from 'bun';

/**
 * Whether `client` is the handle of a `sql.begin()` transaction (or of a savepoint in one).
 * Bun gives only those a `savepoint()` method; the pool and reserved connections have none.
 */
export function isTransaction(client: unknown): client is SQL {
  return (
    typeof client === 'function' &&
    typeof (client as { savepoint?: unknown }).savepoint === 'function'
  );
}
