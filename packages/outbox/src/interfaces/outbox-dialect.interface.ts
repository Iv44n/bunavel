import type { SQL } from 'bun';
import type { OutboxDialectName } from '../outbox.types';
import type { TableNames } from '../utils/table-names';

/** @internal A message row as the driver returns it (bigints may come back as strings). */
export interface OutboxRow {
  seq: number | string;
  id: string;
  topic: string;
  message_key: string | null;
  payload: string;
  headers: string | null;
  status: string;
  attempts: number | string;
  available_at: number | string;
  locked_until: number | string | null;
  locked_by: string | null;
  last_error: string | null;
  dead_reason: string | null;
  created_at: number | string;
  published_at: number | string | null;
  failed_at: number | string | null;
}

/**
 * @internal What differs between Postgres, MySQL and SQLite. Every time is epoch ms read from
 * the database's clock (`now()`), so relays on hosts with skewed clocks agree on leases.
 * Everything else is shared SQL (`dialects/outbox-store.ts`), written once with Bun's tagged
 * templates, which bind parameters in each adapter's own style.
 */
export interface OutboxDialect {
  readonly name: OutboxDialectName;
  /** LISTEN/NOTIFY (Postgres). */
  readonly supportsListen: boolean;
  /** An SQL fragment: the database clock in epoch ms. */
  now(client: SQL): SQL.Query<unknown>;
  /** The same clock as raw SQL text, for DDL scripts. */
  readonly nowSql: string;
  /**
   * The whole latest schema, one statement per entry, every one `create ... if not exists`:
   * migrations run it to recreate a table that went missing after its version was recorded.
   */
  schema(names: TableNames): string[];
  /**
   * SQLite: the client is one connection, so a statement sent while the app has a
   * transaction open runs inside it (and is rolled back with it). The store then runs each
   * of its own statements in a `sql.begin()` of its own, which queues behind that one.
   */
  readonly ownTransactions?: boolean;
  /** One-time connection setup (SQLite's busy timeout). */
  prepare?(sql: SQL): Promise<void>;
  /**
   * Lease up to `batch` due messages to `token` for `leaseMs`, skipping rows another relay
   * holds and every message whose key has an earlier pending one. Bumps `attempts`.
   */
  claim(
    sql: SQL,
    names: TableNames,
    batch: number,
    leaseMs: number,
    token: string,
  ): Promise<OutboxRow[]>;
  /** Make writers of the same keys wait for this transaction (sorted, so no deadlocks). */
  lockKeys(tx: SQL, names: TableNames, keys: string[]): Promise<void>;
  /** Insert an inbox record unless it exists. True when this call inserted it. */
  insertInbox(
    tx: SQL,
    names: TableNames,
    consumer: string,
    messageId: string,
    at: SQL.Query<unknown>,
  ): Promise<boolean>;
  /** MySQL: delete up to `limit` rows of the key-lock table with no pending message. */
  sweepKeys?(sql: SQL, names: TableNames, limit: number): Promise<number>;
  /**
   * Delete up to `limit` rows of `table` matching `where` (a fragment); `keyColumns` is the
   * table's primary key (internal, never user input). Returns the count.
   */
  deleteLimited(
    sql: SQL,
    table: string,
    keyColumns: string,
    where: SQL.Query<unknown>,
    limit: number,
  ): Promise<number>;
}
