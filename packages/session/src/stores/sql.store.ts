import type { SQL } from 'bun';
import { checkLegacyTable, SqlModule } from '@bunavel/sql';
import {
  bigintType,
  createTableTail,
  detectDialect,
  ensureBusyTimeout,
  epochMsSql,
  isSqlDialect,
  migrateByDefault,
  quoteIdentifier,
  ReadyOnce,
  splitTableName,
  type SqlDialectName,
} from '@bunavel/store-kit';
import type {
  SessionRecord,
  SessionStore,
  SessionStoreFactory,
} from '../interfaces/store.interface';
import { hashId } from '../utils/session-id';

type Dialect = SqlDialectName;

function dialectOf(sql: SQL): Dialect {
  return detectDialect(
    sql,
    (adapter) => new TypeError(`sqlStore: unsupported Bun.sql adapter "${adapter}"`),
  );
}

function tableParts(dialect: Dialect, table: string): string[] {
  const max = dialect === 'postgres' ? 2 : 1;
  const parts = splitTableName(table, max, 48);

  if (!parts)
    throw new TypeError(
      `sqlStore: table must be ${max === 2 ? '"name" or "schema.name"' : '"name"'} (letters, digits, _), got ${String(table)}`,
    );

  return parts;
}

function ddl(dialect: Dialect, table: string): string[] {
  const parts = tableParts(dialect, table);
  const t = quoteIdentifier(dialect, parts.join('.'));
  const idx = quoteIdentifier(dialect, `${parts.at(-1)!}_expires_idx`);
  const mysql = dialect === 'mysql';
  const big = bigintType(dialect);

  return [
    `create table if not exists ${t} (
  id ${mysql ? 'varchar(64) collate utf8mb4_bin' : 'varchar(64)'} not null primary key,
  data ${mysql ? 'mediumtext' : 'text'} not null,
  last_seen ${big} not null,
  expires_at ${big} not null${mysql ? `,\n  key ${idx} (expires_at)` : ''}
)${createTableTail(dialect)}`,
    ...(mysql ? [] : [`create index if not exists ${idx} on ${t} (expires_at)`]),
  ];
}

/** The sessions table's DDL for your own migrations, every statement ending in `;`. */
export function sessionSchemaSql(dialect: Dialect, options: { table?: string } = {}): string {
  if (!isSqlDialect(dialect))
    throw new TypeError(
      `sessionSchemaSql: dialect must be postgres, mysql or sqlite, got ${String(dialect)}`,
    );

  return ddl(dialect, options.table ?? 'bunavel_sessions')
    .map((s) => `${s};`)
    .join('\n');
}

export interface SqlSessionStoreOptions {
  /** Table name (`schema.name` on Postgres). Default `'bunavel_sessions'`. */
  table?: string;
  /** Create the table in `init()`. Default true unless NODE_ENV=production. */
  migrate?: boolean;
  /** How often expired sessions are deleted, in ms (0: never; call `prune()`). Default 10 min. */
  pruneInterval?: number;
}

export interface SqlSessionStoreFactoryOptions extends SqlSessionStoreOptions {
  /** A client of your own. Default: SqlModule's connection (`connection` names one). */
  sql?: SQL;
  connection?: string;
}

/**
 * Sessions in a table on a Bun SQL client: Postgres, MySQL 8 or SQLite. One select to load,
 * one insert for a new session, one update (only while the row exists) to save or touch; a
 * touch sets `last_seen` and `expires_at` and leaves the data alone. Rows are
 * keyed by a SHA-256 of the session id; expired rows are ignored on read and pruned in the
 * background. Expiry is judged on the database's clock (epoch ms).
 */
export class SqlSessionStore implements SessionStore {
  readonly dialect: Dialect;
  private readonly table: string;
  private readonly migrate: boolean;
  private readonly defaultTable: boolean;
  private readonly pruneInterval: number;
  private timer: ReturnType<typeof setInterval> | undefined;
  private readonly readiness = new ReadyOnce(() => this.setUp());

  constructor(
    readonly sql: SQL,
    options: SqlSessionStoreOptions = {},
  ) {
    this.dialect = dialectOf(sql);
    this.table = options.table ?? 'bunavel_sessions';
    this.defaultTable = options.table === undefined;
    tableParts(this.dialect, this.table);
    this.migrate = migrateByDefault(options.migrate);
    this.pruneInterval = options.pruneInterval ?? 10 * 60_000;
  }

  /**
   * Create the table (`migrate`), else check it exists, then start pruning. The setup runs
   * once: callers at the same time share it, and a failed run is forgotten so the next call
   * retries. Pruning starts again on an `init()` after `close()`.
   */
  async init(): Promise<void> {
    await this.readiness.ready();

    if (this.pruneInterval > 0 && this.timer === undefined) {
      this.timer = setInterval(() => {
        this.prune().catch((error: unknown) =>
          console.error('[bunavel] session: pruning expired sessions failed', error),
        );
      }, this.pruneInterval);
      this.timer.unref?.();
    }
  }

  private async setUp(): Promise<void> {
    if (this.dialect === 'sqlite') await ensureBusyTimeout(this.sql);

    if (this.defaultTable)
      await checkLegacyTable(this.sql, {
        legacy: 'sessions',
        current: this.table,
        owner: 'session sqlStore',
        columns: ['id', 'data', 'last_seen', 'expires_at'],
        keep: "table: 'sessions'",
        explicit: "table: 'bunavel_sessions'",
      });

    if (this.migrate) {
      for (const s of ddl(this.dialect, this.table)) await this.sql.unsafe(s);
    } else {
      try {
        await this.sql`select 1 from ${this.sql(this.table)} limit 1`;
      } catch (error) {
        throw new Error(
          `sqlStore: the ${this.table} table is missing and migrate is off: apply sessionSchemaSql('${this.dialect}') in a migration`,
          { cause: error },
        );
      }
    }
  }

  async close(): Promise<void> {
    clearInterval(this.timer);
    this.timer = undefined;
  }

  /** Deletes expired sessions (by the database's clock); returns how many. */
  async prune(): Promise<number> {
    const r = await this.sql`delete from ${this.sql(this.table)} where expires_at <= ${this.now()}`;

    return r.affectedRows ?? r.count;
  }

  async get(id: string): Promise<SessionRecord | undefined> {
    const [row] = await this.sql<Array<{ data: string; last_seen: unknown }>>`
      select data, last_seen from ${this.sql(this.table)}
       where id = ${hashId(id)} and expires_at > ${this.now()}`;

    if (!row) return undefined;

    const rest = JSON.parse(row.data) as Omit<SessionRecord, 'lastSeen'>;

    return { ...rest, lastSeen: Number(row.last_seen) };
  }

  async create(id: string, record: SessionRecord, ttl: number): Promise<void> {
    const t = this.sql(this.table);
    const { lastSeen, ...rest } = record;
    const data = JSON.stringify(rest);
    const key = hashId(id);
    const ms = Math.ceil(ttl);

    // A fresh random id; replacing a row with the same hash is a 2^-256 event, but stays safe.
    if (this.dialect === 'mysql')
      await this.sql`
        insert into ${t} (id, data, last_seen, expires_at)
        values (${key}, ${data}, ${lastSeen}, ${this.now()} + ${ms})
        on duplicate key update data = values(data), last_seen = values(last_seen),
                                expires_at = values(expires_at)`;
    else
      await this.sql`
        insert into ${t} (id, data, last_seen, expires_at)
        values (${key}, ${data}, ${lastSeen}, ${this.now()} + ${ms})
        on conflict (id) do update set data = excluded.data, last_seen = excluded.last_seen,
                                       expires_at = excluded.expires_at`;
  }

  /** Writes the session whether or not it exists (the same as create()). */
  set(id: string, record: SessionRecord, ttl: number): Promise<void> {
    return this.create(id, record, ttl);
  }

  async update(id: string, record: SessionRecord, ttl: number): Promise<boolean> {
    const { lastSeen, ...rest } = record;
    const r = await this.sql`
      update ${this.sql(this.table)}
         set data = ${JSON.stringify(rest)}, last_seen = ${lastSeen},
             expires_at = ${this.now()} + ${Math.ceil(ttl)}
       where id = ${hashId(id)} and expires_at > ${this.now()}`;

    return this.changed(r, id);
  }

  async touch(id: string, lastSeen: number, ttl: number): Promise<boolean> {
    const r = await this.sql`
      update ${this.sql(this.table)}
         set last_seen = ${lastSeen}, expires_at = ${this.now()} + ${Math.ceil(ttl)}
       where id = ${hashId(id)} and expires_at > ${this.now()}`;

    return this.changed(r, id);
  }

  /**
   * Whether an update found its row. MySQL counts rows whose values changed, not rows found:
   * two identical writes in the same millisecond would look like a missing session, so a
   * 0 there is checked with a select.
   */
  private async changed(r: { affectedRows?: number | null; count: number }, id: string) {
    if ((r.affectedRows ?? r.count) === 1) return true;

    if (this.dialect !== 'mysql') return false;

    const rows = await this.sql`
      select 1 as ok from ${this.sql(this.table)}
       where id = ${hashId(id)} and expires_at > ${this.now()}`;

    return rows.length === 1;
  }

  async destroy(id: string): Promise<void> {
    await this.sql`delete from ${this.sql(this.table)} where id = ${hashId(id)}`;
  }

  /** The database's clock in epoch ms, so instances with skewed clocks agree on expiry. */
  private now() {
    return this.sql.unsafe(epochMsSql(this.dialect));
  }
}

/** The SQL store for `SessionModule.forRoot({ store })`, on `sql`, else SqlModule's connection. */
export function sqlStore(options: SqlSessionStoreFactoryOptions = {}): SessionStoreFactory {
  const { sql, connection, ...storeOptions } = options;

  return {
    kind: 'sql',
    create(resolve) {
      const client = sql ?? resolve(SqlModule.token(connection));

      if (!client)
        throw new Error(
          connection === undefined
            ? 'sqlStore: no Bun SQL client: pass sql, or register SqlModule'
            : `sqlStore: no SqlModule connection named "${connection}"; register it with SqlModule.forRoot({ name: '${connection}', ... })`,
        );

      return new SqlSessionStore(client, storeOptions);
    },
  };
}
