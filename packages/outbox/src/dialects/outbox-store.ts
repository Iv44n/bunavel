import { sql as defaultSql, type SQL } from 'bun';
import { inject } from '@bunavel/core';
import { checkLegacyTable, SqlModule } from '@bunavel/sql';
import { OutboxSchemaError } from '../errors';
import type { OutboxDialect, OutboxRow } from '../interfaces/outbox-dialect.interface';
import type { OutboxStats } from '../interfaces/outbox-stats.interface';
import { DEFAULT_TABLE, OUTBOX_OPTIONS } from '../outbox.constants';
import type { DeadLetterReason } from '../outbox.types';
import { num } from '../utils/rows';
import { tableNames, type TableNames } from '../utils/table-names';
import { dialectOf } from './create-dialect';
import {
  applyMigrations,
  LATEST_VERSION,
  migrateCommand,
  probeSchema,
  schemaVersion,
} from './schema-tasks';
import { readStats } from './stats-query';

/** @internal A message ready to insert (payload and headers already JSON). */
export interface NewRow {
  id: string;
  topic: string;
  key: string | null;
  payload: string;
  headers: string | null;
  /** Absolute epoch ms (from `availableAt`), or undefined for the database clock + `delayMs`. */
  availableAt: number | undefined;
  delayMs: number;
}

/** @internal How a failed attempt ends. */
export interface FailOutcome {
  dead: boolean;
  reason: DeadLetterReason | undefined;
  delayMs: number;
  error: string;
}

/** Rows a write statement changed, across adapters. */
export const changed = (result: { affectedRows?: number | null; count?: number | null }): number =>
  Number(result.affectedRows ?? result.count ?? 0);

/**
 * The outbox tables on one Bun SQL client: schema, inserts, claims and the state changes
 * of a delivery. The SQL that differs per database lives in the dialect; this is the SQL
 * every dialect shares.
 */
export class OutboxStore {
  private readonly options = inject(OUTBOX_OPTIONS);
  readonly sql: SQL = resolveSql(
    this.options.sql,
    this.options.connection,
    inject(SqlModule.token(this.options.connection), { optional: true }),
  );
  readonly dialect: OutboxDialect = dialectOf(this.sql);
  readonly names: TableNames = tableNames(
    this.dialect.name,
    this.options.table,
    this.options.inboxTable,
  );
  private ready: Promise<void> | undefined;

  /**
   * Run statements outside the app's transactions. On SQLite (one connection) that means a
   * transaction of their own, which waits for one the app has open instead of joining it:
   * so never call into the relay or the inbox (outside `processInTransaction`) from inside
   * an open `sql.begin()` on SQLite; it waits for itself.
   */
  exec<T>(fn: (sql: SQL) => Promise<T>): Promise<T> {
    if (!this.dialect.ownTransactions) return fn(this.sql);

    // IMMEDIATE takes the write lock up front: two processes on one file then wait for each
    // other (busy timeout) instead of failing a read-to-write upgrade with SQLITE_BUSY.
    return this.sql.begin('immediate', (tx) => fn(tx)) as Promise<T>;
  }

  /** The database clock (epoch ms), as an SQL fragment for `client`. */
  now(client: SQL = this.sql): SQL.Query<unknown> {
    return this.dialect.now(client);
  }

  onModuleInit(): Promise<void> {
    return this.init();
  }

  /** Create the tables (ensureSchema) or check they exist. Once; a failure can be retried. */
  init(): Promise<void> {
    return (this.ready ??= this.setUp().catch((error: unknown) => {
      this.ready = undefined;
      throw error;
    }));
  }

  private async setUp(): Promise<void> {
    await this.dialect.prepare?.(this.sql);

    if (this.options.defaultTables)
      await checkLegacyTable(this.sql, {
        legacy: 'outbox_messages',
        current: DEFAULT_TABLE,
        owner: 'OutboxModule',
        columns: ['seq', 'topic', 'message_key', 'payload', 'available_at', 'locked_by'],
        keep: "table: 'outbox_messages', inboxTable: 'outbox_inbox'",
        explicit: "table: 'bunavel_outbox_messages'",
        note: 'Rename outbox_inbox (and outbox_messages_keys on MySQL) the same way, then run `bunavel outbox migrate` once.',
      });

    if (this.options.ensureSchema) await this.createSchema();
    else await this.checkSchema();
  }

  private async createSchema(): Promise<void> {
    try {
      await applyMigrations(this.sql, this.dialect, this.names);
    } catch (error) {
      throw new OutboxSchemaError(
        `OutboxModule: creating the outbox tables failed: ${(error as Error)?.message}`,
        { cause: error },
      );
    }
  }

  private async checkSchema(): Promise<void> {
    const n = this.names;
    const version = await schemaVersion(this.sql, n);
    const broken =
      (await probeSchema(this.sql, this.dialect, n)).find((t) => !t.ok) ??
      (version < LATEST_VERSION
        ? {
            error: `schema version ${version} is recorded in ${n.migrations}, ${LATEST_VERSION} is needed`,
          }
        : undefined);

    if (broken)
      throw new OutboxSchemaError(
        `OutboxModule: the outbox tables (${n.messages}, ${n.inbox}) are missing or out of date and ensureSchema is off: ` +
          `run \`${migrateCommand(this.options.table, this.options.inboxTable)}\`, or create them from ` +
          `outboxSchemaSql('${this.dialect.name}') in a migration (${broken.error})`,
      );
  }

  // ---- writes inside the app's transaction ----

  async insert(tx: SQL, rows: NewRow[]): Promise<void> {
    const keys = [...new Set(rows.map((r) => r.key).filter((k): k is string => k !== null))];

    if (keys.length > 0) await this.dialect.lockKeys(tx, this.names, keys.sort());

    const t = tx(this.names.messages);

    for (const r of rows) {
      const now = () => this.dialect.now(tx);

      if (r.availableAt !== undefined)
        await tx`insert into ${t} (id, topic, message_key, payload, headers, status, attempts, available_at, created_at)
                 values (${r.id}, ${r.topic}, ${r.key}, ${r.payload}, ${r.headers}, 'pending', 0, ${r.availableAt}, ${now()})`;
      else
        await tx`insert into ${t} (id, topic, message_key, payload, headers, status, attempts, available_at, created_at)
                 values (${r.id}, ${r.topic}, ${r.key}, ${r.payload}, ${r.headers}, 'pending', 0, ${now()} + ${r.delayMs}, ${now()})`;
    }
  }

  // ---- the relay ----

  async claim(batch: number, leaseMs: number, token: string): Promise<OutboxRow[]> {
    const rows = await this.exec((sql) =>
      this.dialect.claim(sql, this.names, batch, leaseMs, token),
    );

    return [...rows].sort((a, b) => num(a.seq) - num(b.seq));
  }

  /** Mark published (or delete it). False if the lease was lost to another relay. */
  complete(seq: number, token: string, deleteRow: boolean): Promise<boolean> {
    return this.exec(async (sql) => {
      const t = sql(this.names.messages);
      const result = deleteRow
        ? await sql`delete from ${t} where seq = ${seq} and locked_by = ${token} and status = 'pending'`
        : await sql`update ${t}
             set status = 'published', published_at = ${this.now(sql)}, locked_until = null, locked_by = null
           where seq = ${seq} and locked_by = ${token} and status = 'pending'`;

      return changed(result) > 0;
    });
  }

  /** Schedule a retry or dead-letter it. False if the lease was lost to another relay. */
  fail(seq: number, token: string, outcome: FailOutcome): Promise<boolean> {
    return this.exec(async (sql) => {
      const t = sql(this.names.messages);
      const now = () => this.now(sql);
      const result = outcome.dead
        ? await sql`update ${t}
             set status = 'dead', dead_reason = ${outcome.reason ?? 'exhausted'}, failed_at = ${now()},
                 last_error = ${outcome.error}, locked_until = null, locked_by = null
           where seq = ${seq} and locked_by = ${token} and status = 'pending'`
        : await sql`update ${t}
             set available_at = ${now()} + ${outcome.delayMs}, last_error = ${outcome.error},
                 locked_until = null, locked_by = null
           where seq = ${seq} and locked_by = ${token} and status = 'pending'`;

      return changed(result) > 0;
    });
  }

  /** Hand claimed rows back unpublished; the attempt they were charged is refunded. */
  async release(seqs: number[], token: string): Promise<number> {
    if (seqs.length === 0) return 0;

    return this.exec(async (sql) => {
      const result = await sql`update ${sql(this.names.messages)}
           set locked_until = null, locked_by = null, attempts = attempts - 1
         where seq in ${sql(seqs)} and locked_by = ${token} and status = 'pending'`;

      return changed(result);
    });
  }

  /** Backlog numbers, from one query. */
  stats(): Promise<OutboxStats> {
    return this.exec((sql) => readStats(sql, this.dialect, this.names));
  }

  /** Delete up to `limit` published rows older than `olderThanMs`. */
  deletePublished(olderThanMs: number, limit: number): Promise<number> {
    return this.exec((sql) =>
      this.dialect.deleteLimited(
        sql,
        this.names.messages,
        'seq',
        sql`status = 'published' and published_at <= ${this.now(sql)} - ${olderThanMs}`,
        limit,
      ),
    );
  }

  /** Delete up to `limit` inbox records older than `olderThanMs`. */
  deleteInbox(olderThanMs: number, limit: number): Promise<number> {
    return this.exec((sql) =>
      this.dialect.deleteLimited(
        sql,
        this.names.inbox,
        'consumer, message_id',
        sql`processed_at <= ${this.now(sql)} - ${olderThanMs}`,
        limit,
      ),
    );
  }

  /** MySQL: delete up to `limit` key-lock rows no pending message uses (0 elsewhere). */
  async deleteUnusedKeys(limit: number): Promise<number> {
    const sweep = this.dialect.sweepKeys;

    if (!sweep) return 0;

    return this.exec((sql) => sweep(sql, this.names, limit));
  }
}

function resolveSql(
  explicit: SQL | undefined,
  connection: string | undefined,
  fromModule: SQL | undefined,
): SQL {
  if (explicit) return explicit;

  if (fromModule) return fromModule;

  if (connection !== undefined)
    throw new Error(
      `OutboxModule: no SqlModule connection named "${connection}"; register it with SqlModule.forRoot({ name: '${connection}', ... })`,
    );

  return defaultSql;
}
