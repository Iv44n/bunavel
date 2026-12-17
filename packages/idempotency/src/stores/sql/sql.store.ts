import type { SQL } from 'bun';
import { checkLegacyTable, SqlModule } from '@bunavel/sql';
import type {
  ClaimResult,
  IdempotencyRecord,
  IdempotencyStore,
  IdempotencyStoreFactory,
  StoredResponse,
} from '../../interfaces/store.interface';
import { checkTable, dialectOf, idempotencyDdl, type SqlDialectName } from './schema';

type Row = {
  fingerprint: string;
  state: string;
  token: string;
  live?: unknown;
  status: unknown;
  status_text: string | null;
  headers: string | null;
  body: Uint8Array | null;
};

export interface SqlIdempotencyStoreOptions {
  /** Table name (`schema.name` on Postgres). Default `'bunavel_idempotency_keys'`. */
  table?: string;
  /** Create the table in `init()`. Default true unless NODE_ENV=production. */
  migrate?: boolean;
  /** How often expired keys are deleted, in ms (0: never; call `prune()` yourself). Default 10 min. */
  pruneInterval?: number;
}

export interface SqlIdempotencyStoreFactoryOptions extends SqlIdempotencyStoreOptions {
  /** A client of your own. Default: SqlModule's connection (`connection` names one). */
  sql?: SQL;
  connection?: string;
}

/** Epoch ms on the database's clock, per dialect. */
const NOW: Record<SqlDialectName, string> = {
  postgres: '(extract(epoch from clock_timestamp()) * 1000)::bigint',
  mysql: 'cast(unix_timestamp(current_timestamp(3)) * 1000 as signed)',
  // julianday() works on every SQLite (unixepoch('subsec') needs 3.42).
  sqlite: "cast((julianday('now') - 2440587.5) * 86400000 as integer)",
};

const num = (v: unknown): number => (typeof v === 'number' ? v : Number(v));
const affected = (r: { affectedRows?: number | null; count: number }): number =>
  r.affectedRows ?? r.count;

/**
 * Keys in a table on a Bun SQL client: Postgres, MySQL 8 or SQLite. A claim inserts the key
 * (`on conflict do nothing`, `insert ignore` on MySQL): the primary key lets one insert win,
 * whatever the number of instances. An expired row is taken over with an update conditioned
 * on what was read, so two takeovers can't both win. Expiry is judged on the database's clock (epoch ms), so instances with skewed clocks agree.
 */
export class SqlIdempotencyStore implements IdempotencyStore {
  readonly dialect: SqlDialectName;
  private readonly table: string;
  private readonly migrate: boolean;
  private readonly defaultTable: boolean;
  private readonly pruneInterval: number;
  private timer: ReturnType<typeof setInterval> | undefined;
  private ready: Promise<void> | undefined;

  constructor(
    readonly sql: SQL,
    options: SqlIdempotencyStoreOptions = {},
  ) {
    this.dialect = dialectOf(sql, 'sqlStore');
    this.table = options.table ?? 'bunavel_idempotency_keys';
    this.defaultTable = options.table === undefined;
    checkTable(this.dialect, this.table, 'sqlStore');
    this.migrate = options.migrate ?? process.env.NODE_ENV !== 'production';
    this.pruneInterval = options.pruneInterval ?? 10 * 60_000;
  }

  init(): Promise<void> {
    return (this.ready ??= this.setUp().catch((error: unknown) => {
      this.ready = undefined;
      throw error;
    }));
  }

  private async setUp(): Promise<void> {
    if (this.dialect === 'sqlite') {
      const [row] = await this.sql<Array<{ timeout: number }>>`pragma busy_timeout`;

      if (!row || Number(row.timeout) === 0) await this.sql`pragma busy_timeout = 5000`;
    }

    if (this.defaultTable)
      await checkLegacyTable(this.sql, {
        legacy: 'idempotency_keys',
        current: this.table,
        owner: 'idempotency sqlStore',
        columns: ['idem_key', 'fingerprint', 'state', 'token', 'expires_at'],
        keep: "table: 'idempotency_keys'",
        explicit: "table: 'bunavel_idempotency_keys'",
      });

    if (this.migrate) {
      for (const s of idempotencyDdl(this.dialect, this.table)) await this.sql.unsafe(s);
    } else {
      try {
        await this.sql`select 1 from ${this.sql(this.table)} limit 1`;
      } catch (error) {
        throw new Error(
          `sqlStore: the ${this.table} table is missing and migrate is off: apply idempotencySchemaSql('${this.dialect}') in a migration`,
          { cause: error },
        );
      }
    }

    if (this.pruneInterval > 0) {
      this.timer = setInterval(() => {
        this.prune().catch((error: unknown) =>
          console.error('[bunavel] idempotency: pruning expired keys failed', error),
        );
      }, this.pruneInterval);
      this.timer.unref?.();
    }
  }

  async close(): Promise<void> {
    clearInterval(this.timer);
    this.timer = undefined;
  }

  /** Deletes expired keys (by the database's clock); returns how many. */
  async prune(): Promise<number> {
    return affected(await this.sql`delete from ${this.t()} where expires_at <= ${this.now()}`);
  }

  async claim(key: string, fingerprint: string, lockMs: number): Promise<ClaimResult> {
    const t = this.t();
    const lock = Math.ceil(lockMs);

    for (let attempt = 0; attempt < 5; attempt++) {
      const token = crypto.randomUUID();

      if (await this.insert(key, fingerprint, token, lock)) return { claimed: true, token };

      const [row] = await this.sql<Row[]>`
        select fingerprint, state, token, status, status_text, headers, body,
               case when expires_at > ${this.now()} then 1 else 0 end as live
          from ${t} where idem_key = ${key}`;

      if (!row) continue; // released or pruned meanwhile

      if (Number(row.live) === 1) return { claimed: false, record: recordOf(row) };

      // Expired: take it over, only if nobody changed it since it was read.
      const r = await this.sql`
        update ${t} set fingerprint = ${fingerprint}, state = 'pending', token = ${token},
               expires_at = ${this.now()} + ${lock}, status = null, status_text = null,
               headers = null, body = null, created_at = ${this.now()}
         where idem_key = ${key} and token = ${row.token} and state = ${row.state}
           and expires_at <= ${this.now()}`;

      if (affected(r) === 1) return { claimed: true, token };
    }

    throw new Error('sqlStore: the key kept changing while it was claimed');
  }

  private async insert(
    key: string,
    fingerprint: string,
    token: string,
    lock: number,
  ): Promise<boolean> {
    const t = this.t();

    if (this.dialect === 'mysql') {
      // A no-op update on a duplicate affects 0 rows, an insert 1 (and unlike an ignoring
      // insert, other errors still throw).
      const r = await this.sql`
        insert into ${t} (idem_key, fingerprint, state, token, expires_at, created_at)
        values (${key}, ${fingerprint}, 'pending', ${token}, ${this.now()} + ${lock}, ${this.now()})
        on duplicate key update idem_key = idem_key`;

      return affected(r) === 1;
    }

    const rows = await this.sql`
      insert into ${t} (idem_key, fingerprint, state, token, expires_at, created_at)
      values (${key}, ${fingerprint}, 'pending', ${token}, ${this.now()} + ${lock}, ${this.now()})
      on conflict (idem_key) do nothing returning 1 as ok`;

    return rows.length === 1;
  }

  async get(key: string): Promise<IdempotencyRecord | undefined> {
    const [row] = await this.sql<Row[]>`
      select fingerprint, state, token, status, status_text, headers, body
        from ${this.t()} where idem_key = ${key} and expires_at > ${this.now()}`;

    return row ? recordOf(row) : undefined;
  }

  async complete(
    key: string,
    token: string,
    response: StoredResponse,
    ttl: number,
  ): Promise<boolean> {
    const r = await this.sql`
      update ${this.t()} set state = 'done', status = ${response.status},
             status_text = ${response.statusText || null},
             headers = ${JSON.stringify(response.headers)}, body = ${response.body},
             expires_at = ${this.now()} + ${Math.ceil(ttl)}
       where idem_key = ${key} and token = ${token} and state = 'pending'
         and expires_at > ${this.now()}`;

    return affected(r) === 1;
  }

  async release(key: string, token: string): Promise<boolean> {
    const r = await this.sql`
      delete from ${this.t()} where idem_key = ${key} and token = ${token} and state = 'pending'`;

    return affected(r) === 1;
  }

  async renew(key: string, token: string, lockMs: number): Promise<boolean> {
    const r = await this.sql`
      update ${this.t()} set expires_at = ${this.now()} + ${Math.ceil(lockMs)}
       where idem_key = ${key} and token = ${token} and state = 'pending'
         and expires_at > ${this.now()}`;

    if (affected(r) === 1) return true;

    if (this.dialect !== 'mysql') return false;

    // MySQL counts changed rows: a renewal within the same millisecond changes nothing.
    const rows = await this.sql`
      select 1 as ok from ${this.t()}
       where idem_key = ${key} and token = ${token} and state = 'pending'
         and expires_at > ${this.now()}`;

    return rows.length === 1;
  }

  /** The database's clock in epoch ms, so instances with skewed clocks agree on expiry. */
  private now() {
    return this.sql.unsafe(NOW[this.dialect]);
  }

  private t() {
    return this.sql(this.table);
  }
}

function recordOf(row: Row): IdempotencyRecord {
  if (row.state === 'pending') return { state: 'pending', fingerprint: row.fingerprint };

  return {
    state: 'done',
    fingerprint: row.fingerprint,
    response: {
      status: num(row.status),
      ...(row.status_text ? { statusText: row.status_text } : {}),
      headers: row.headers ? (JSON.parse(row.headers) as Array<[string, string]>) : [],
      body: row.body ? new Uint8Array(row.body) : new Uint8Array(0),
    },
  };
}

/**
 * The SQL store for `IdempotencyModule.forRoot({ store })`, on `sql`, else SqlModule's
 * connection (`connection` names one).
 */
export function sqlStore(options: SqlIdempotencyStoreFactoryOptions = {}): IdempotencyStoreFactory {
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

      return new SqlIdempotencyStore(client, storeOptions);
    },
  };
}
