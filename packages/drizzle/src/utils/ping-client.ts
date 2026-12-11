import type { Database } from 'bun:sqlite';
import type { SQL } from 'bun';
import { clientKind } from './client-kind';

/**
 * `select 1` on the database's client. A Bun.sql query is cancelled when `signal` aborts.
 * bun:sqlite is synchronous (an in-process file), so there is nothing to cancel.
 */
export async function pingClient(client: unknown, signal?: AbortSignal): Promise<void> {
  const kind = clientKind(client);

  if (kind === 'bun-sqlite') {
    (client as Database).query('select 1').get();

    return;
  }

  if (kind === 'other') throw new Error("can't ping this client: it is not a Bun SQL client");

  const query = (client as SQL)`select 1`;

  // A block body: cancel() returns the query, and a rejected promise returned from an event
  // listener is reported as unhandled by Bun.
  const onAbort = () => {
    query.cancel();
  };

  signal?.addEventListener('abort', onAbort, { once: true });

  try {
    await query;
  } finally {
    signal?.removeEventListener('abort', onAbort);
  }
}
