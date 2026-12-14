import { followTransaction, type TransactionLink } from '@bunavel/core/internal';
import { transactionLookup, type DrizzleTransactionHost } from '../drizzle-transaction-host';
import type { DrizzleDatabase } from '../drizzle.types';
import { clientKind } from './client-kind';

type Callback = (tx: unknown) => unknown;
type Transaction = (fn: unknown, config?: unknown) => unknown;

interface Link extends TransactionLink {
  host?: DrizzleTransactionHost;
}

const none = (): undefined => undefined;

// Each transaction-aware database, to its link to the host it follows.
const links = new WeakMap<object, Link>();

/**
 * `db`, following the transactions of the `DrizzleModule` database it is provided as: inside
 * one, each property read resolves on the transaction (see `followTransaction()`).
 * `@InjectDrizzle()` injects the module's database this way, and `drizzleInMemory()` returns
 * one. Wrap another database you swap in for tests, so it follows them too:
 *
 *   Test.createTestingModule(AppModule)
 *     .overrideProvider(getDrizzleToken())
 *     .useValue(transactionAware(drizzle(testSql)))
 *
 * - What only the database has (`$client`, `batch`...) is the database's, inside one too.
 * - What only a transaction has (`rollback()`, `setTransaction()`) is there inside one only.
 * - `transaction(fn, config)` goes through the host, so the injected database follows it in
 *   `fn` too: a transaction outside one, a savepoint inside one (which takes no config).
 * - On bun:sqlite, whose transactions are synchronous, `transaction()` stays Drizzle's own (the
 *   database's, or the transaction's savepoint inside one).
 */
export function transactionAware<D extends object>(db: D): D {
  if (links.has(db)) return db;

  const link: Link = { current: none };

  const transaction = (fn: unknown, config?: unknown): unknown => {
    const host = link.host;

    if (!host || typeof fn !== 'function')
      return (db as unknown as { transaction: Transaction }).transaction(fn, config);

    const options = host.isTransactionActive()
      ? { propagation: 'nested' as const, config }
      : { config };

    return host.withTransaction(options as never, () => (fn as Callback)(host.tx));
  };

  const sqlite = clientKind((db as DrizzleDatabase).$client) === 'bun-sqlite';
  const stand = followTransaction(db, link, sqlite ? undefined : ['transaction', transaction]);

  links.set(stand, link);

  return stand;
}

/** @internal Points a transaction-aware database at the host whose transactions it follows. */
export function linkHost(db: object, host: DrizzleTransactionHost): void {
  const link = links.get(db);

  if (!link) return;

  link.host = host;
  link.current = transactionLookup(host);
}
