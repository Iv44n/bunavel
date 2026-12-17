import type { SQL } from 'bun';
import { checkLegacyTable, SqlModule } from '@bunavel/sql';
import type {
  SessionRecord,
  SessionStore,
  SessionStoreFactory,
} from '../interfaces/store.interface';
import { hashId } from '../utils/session-id';

type Dialect = 'postgres' | 'mysql' | 'sqlite';
const IDENT = /^[A-Za-z_][A-Za-z0-9_]{0,47}$/;

/** Epoch ms on the database's clock, per dialect. */
const NOW: Record<Dialect, string> = {
  postgres: '(extract(epoch from clock_timestamp()) * 1000)::bigint',
  mysql: 'cast(unix_timestamp(current_timestamp(3)) * 1000 as signed)',
  // julianday() works on every SQLite (unixepoch('subsec') needs 3.42).
  sqlite: "cast((julianday('now') - 2440587.5) * 86400000 as integer)",
};

function dialectOf(sql: SQL): Dialect {
  const adapter = (sql as { options?: { adapter?: string } }).options?.adapter ?? 'postgres';

  if (adapter === 'mariadb' || adapter === 'mysql') return 'mysql';

  if (adapter === 'postgres' || adapter === 'sqlite') return adapter;

  throw new TypeError(`sqlStore: unsupported Bun.sql adapter "${adapter}"`);
}

function tableParts(dialect: Dialect, table: string): string[] {
  const parts = typeof table === 'string' ? table.split('.') : [];
  const max = dialect === 'postgres' ? 2 : 1;

  if (parts.length < 1 || parts.length > max || !parts.every((p) => IDENT.test(p)))
    throw new TypeError(
      `sqlStore: table must be ${max === 2 ? '"name" or "schema.name"' : '"name"'} (letters, digits, _), got ${String(table)}`,
    );

  return parts;
}

function ddl(dialect: Dialect, table: string): string[] {
  const parts = tableParts(dialect, table);
  const q = dialect === 'mysql' ? '`' : '"';
  const t = parts.map((p) => `${q}${p}${q}`).join('.');
  const idx = `${q}${parts.at(-1)!}_expires_idx${q}`;
  const mysql = dialect === 'mysql';
  const big = dialect === 'sqlite' ? 'integer' : 'bigint';

  return [
    `create table if not exists ${t} (
  id ${mysql ? 'varchar(64) collate utf8mb4_bin' : 'varchar(64)'} not null primary key,
  data ${mysql ? 'mediumtext' : 'text'} not null,
  last_seen ${big} not null,
  expires_at ${big} not null${mysql ? `,\n  key ${idx} (expires_at)` : ''}
)${mysql ? ' engine=InnoDB default charset=utf8mb4' : ''}`,
    ...(mysql ? [] : [`create index if not exists ${idx} on ${t} (expires_at)`]),
  ];
}

/** The sessions table's DDL for your own migrations, every statement ending in `;`. */
export function sessionSchemaSql(dialect: Dialect, options: { table?: string } = {}): string {
  if (dialect !== 'postgres' && dialect !== 'mysql' && dialect !== 'sqlite')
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

  constructor(
    readonly sql: SQL,
    options: SqlSessionStoreOptions = {},
  ) {
    this.dialect = dialectOf(sql);
    this.table = options.table ?? 'bunavel_sessions';
    this.defaultTable = options.table === undefined;
    tableParts(this.dialect, this.table);
    this.migrate = options.migrate ?? process.env.NODE_ENV !== 'production';
    this.pruneInterval = options.pruneInterval ?? 10 * 60_000;
  }

  async init(): Promise<void> {
    if (this.dialect === 'sqlite') {
      const [row] = await this.sql<Array<{ timeout: number }>>`pragma busy_timeout`;

      if (!row || Number(row.timeout) === 0) await this.sql`pragma busy_timeout = 5000`;
    }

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

    if (this.pruneInterval > 0 && this.timer === undefined) {
      this.timer = setInterval(() => {
        this.prune().catch((error: unknown) =>
          console.error('[bunavel] session: pruning expired sessions failed', error),
        );
      }, this.pruneInterval);
      this.timer.unref?.();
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
    return this.sql.unsafe(NOW[this.dialect]);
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
