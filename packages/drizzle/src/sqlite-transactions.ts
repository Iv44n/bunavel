import type { Database } from 'bun:sqlite';

const BEHAVIORS = new Set(['deferred', 'immediate', 'exclusive']);

/** Who is asking, and how long it may wait for its turn. */
export interface SqliteTurn {
  host: string;
  timeout?: number;
}

/**
 * Async transactions on bun:sqlite. Drizzle's `bun-sqlite` driver wraps the callback in
 * bun:sqlite's synchronous `db.transaction()`, which commits when the callback returns: for an
 * async callback, at its first await, and a later throw rolls nothing back. So the host sends
 * BEGIN, awaits the callback, then COMMIT or ROLLBACK, and savepoints the same way.
 *
 * The connection is single, so transactions take turns (the next BEGIN waits for the previous
 * COMMIT). Turns belong to the Database, shared by every host on it (two names, or two apps,
 * on one client). A query from outside the transaction that runs while it is open runs
 * inside it, as with Bun.sql's SQLite adapter.
 */
export class SqliteTransactions {
  private tail: Promise<unknown> = Promise.resolve();
  private savepoints = 0;

  constructor(private readonly client: Database) {}

  begin(
    db: unknown,
    fn: (tx: unknown) => Promise<unknown>,
    config: unknown,
    turn: SqliteTurn,
  ): Promise<unknown> {
    const behavior = (config as { behavior?: string } | undefined)?.behavior ?? 'deferred';

    if (!BEHAVIORS.has(behavior))
      throw new TypeError(`SQLite transaction behavior must be deferred, immediate or exclusive`);

    const run = async () => {
      this.client.run(`begin ${behavior}`);

      try {
        const result = await fn(db);

        this.client.run('commit');

        return result;
      } catch (error) {
        if (this.client.inTransaction) this.client.run('rollback');

        throw error;
      }
    };

    const previous = this.tail;
    const next = waitTurn(previous, turn).then(run);

    // The next turn waits for this one, and for the previous one even if this one gave up.
    // Mapped to undefined so each turn doesn't keep the results (and the chain) alive.
    this.tail = Promise.allSettled([previous, next]).then(() => undefined);

    return next;
  }

  async savepoint(tx: unknown, fn: (tx: unknown) => Promise<unknown>): Promise<unknown> {
    const name = `bunavel_sp${++this.savepoints}`;

    this.client.run(`savepoint ${name}`);

    try {
      const result = await fn(tx);

      this.client.run(`release savepoint ${name}`);

      return result;
    } catch (error) {
      if (this.client.inTransaction) {
        this.client.run(`rollback to savepoint ${name}`);
        this.client.run(`release savepoint ${name}`);
      }

      throw error;
    }
  }
}

async function waitTurn(previous: Promise<unknown>, turn: SqliteTurn): Promise<void> {
  if (turn.timeout === undefined) {
    await previous;

    return;
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () =>
        reject(
          new Error(
            `DrizzleTransactionHost(${turn.host}): waited ${turn.timeout}ms for the SQLite` +
              ' connection; another transaction on it has not finished (one that never settles' +
              ' holds it forever)',
          ),
        ),
      turn.timeout,
    );
  });

  try {
    await Promise.race([previous, expired]);
  } finally {
    clearTimeout(timer);
  }
}

const shared = new WeakMap<Database, SqliteTransactions>();

/** The turn-taking of a bun:sqlite Database, shared by every host on it. */
export function sqliteTransactionsFor(client: Database): SqliteTransactions {
  let t = shared.get(client);

  if (!t) shared.set(client, (t = new SqliteTransactions(client)));

  return t;
}
