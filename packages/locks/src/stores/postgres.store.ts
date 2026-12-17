import { sql as defaultSql, type SQL } from 'bun';
import { checkLegacyTable, SqlModule } from '@bunavel/sql';
import type {
  LockAcquireResult,
  LockStore,
  LockStoreFactory,
} from '../interfaces/lock-store.interface';
import type {
  PostgresLockStoreFactoryOptions,
  PostgresLockStoreOptions,
} from '../interfaces/postgres-lock-store-options.interface';

const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;

function checkTable(table: string): string[] {
  const parts = typeof table === 'string' ? table.split('.') : [];

  if (parts.length < 1 || parts.length > 2 || !parts.every((p) => IDENT.test(p) && p.length < 64))
    throw new Error(
      `postgresLockStore: table must be "name" or "schema.name" (letters, digits, _), got ${String(table)}`,
    );

  return parts;
}

const quote = (parts: string[]) => parts.map((p) => `"${p}"`).join('.');

function names(table: string) {
  const parts = checkTable(table);
  const seqParts = [...parts.slice(0, -1), `${parts.at(-1)!}_fencing_token_seq`];

  return { table: quote(parts), sequence: quote(seqParts) };
}

/**
 * The DDL the Postgres store needs, for your migration tool. The row of a key is kept after
 * release (owner set to null), so its fencing token keeps growing; the table holds one row
 * per distinct key ever locked.
 */
export function lockTableSql(table = 'bunavel_locks'): string {
  const n = names(table);

  return `create sequence if not exists ${n.sequence};
create table if not exists ${n.table} (
  key text primary key,
  owner text,
  fencing_token bigint not null,
  expires_at timestamptz not null
);`;
}

/**
 * Create the lock table and its sequence if they don't exist. Safe to run from several
 * instances at once: Postgres can fail a concurrent `create ... if not exists` with a
 * unique violation, so a failure is retried while the objects aren't visible yet.
 */
export async function createLockTable(sql: SQL, options: { table?: string } = {}): Promise<void> {
  const n = names(options.table ?? 'bunavel_locks');
  const ddl = lockTableSql(options.table ?? 'bunavel_locks');

  for (let attempt = 1; ; attempt++) {
    try {
      // No parameters, so Bun sends it with the simple protocol: two statements in one call.
      await sql.unsafe(ddl);

      return;
    } catch (error) {
      const [row] = await sql<Array<{ ok: boolean }>>`
        select to_regclass(${n.table}) is not null and to_regclass(${n.sequence}) is not null as ok`;

      if (row?.ok) return;

      if (attempt >= 5) throw error;

      await Bun.sleep(20 * attempt);
    }
  }
}

function isSerializationFailure(error: unknown): boolean {
  const e = error as { errno?: unknown; code?: unknown } | null;

  return e?.errno === '40001' || e?.code === '40001';
}

/**
 * Leases in a Postgres table, on Bun's SQL client. One statement per operation, each
 * atomic on its own row, with expiry on the database clock (`clock_timestamp()`), so
 * instances with skewed clocks agree. Fencing tokens come from a sequence, and never go
 * down for a key: `greatest(nextval(...), previous + 1)`.
 *
 * Why not `pg_advisory_lock()`: an advisory lock belongs to a database session, so it
 * pins one pooled connection for as long as it's held, can't be renewed or expire on its
 * own (a stuck holder holds it until its connection dies), and has no fencing token.
 */
export class PostgresLockStore implements LockStore {
  private readonly table: string[];
  private readonly sequence: string;
  private readonly createTable: boolean;
  private readonly defaultTable: boolean;
  private ready: Promise<void> | undefined;

  constructor(
    private readonly sql: SQL,
    options: PostgresLockStoreOptions = {},
  ) {
    const adapter = (sql as { options?: { adapter?: string } }).options?.adapter;

    if (adapter !== undefined && adapter !== 'postgres')
      throw new Error(`postgresLockStore needs a PostgreSQL connection, got a ${adapter} one`);

    this.table = checkTable(options.table ?? 'bunavel_locks');
    this.sequence = names(options.table ?? 'bunavel_locks').sequence;
    this.createTable = options.createTable ?? true;
    this.defaultTable = options.table === undefined;
  }

  /**
   * Boot check (LocksModule runs it in onModuleInit): create the table and sequence, or
   * with `createTable: false`, check that they exist, so a missing migration or a bad
   * connection fails boot instead of the first lock.
   */
  init(): Promise<void> {
    return (this.ready ??= this.setUp().catch((error: unknown) => {
      this.ready = undefined;
      throw error;
    }));
  }

  private async setUp(): Promise<void> {
    if (this.defaultTable)
      await checkLegacyTable(this.sql, {
        legacy: 'locks',
        current: 'bunavel_locks',
        owner: 'postgresLockStore',
        columns: ['key', 'owner', 'fencing_token', 'expires_at'],
        keep: "table: 'locks'",
        explicit: "table: 'bunavel_locks'",
        note: 'Rename its sequence locks_fencing_token_seq to bunavel_locks_fencing_token_seq too, so fencing tokens keep increasing.',
      });

    if (!this.createTable) return this.checkTable();

    await createLockTable(this.sql, { table: this.table.join('.') });
  }

  private async checkTable(): Promise<void> {
    const table = quote(this.table);
    const [row] = await this.sql<Array<{ t: boolean; s: boolean }>>`
      select to_regclass(${table}) is not null as t, to_regclass(${this.sequence}) is not null as s`;
    const missing = [!row?.t && `table ${table}`, !row?.s && `sequence ${this.sequence}`].filter(
      Boolean,
    );

    if (missing.length > 0)
      throw new Error(
        `postgresLockStore: ${missing.join(' and ')} not found (createTable is false); create them with lockTableSql() in a migration`,
      );
  }

  async acquire(key: string, owner: string, ttl: number): Promise<LockAcquireResult> {
    if (this.createTable) await this.init();

    const sql = this.sql;

    try {
      return await this.tryAcquire(sql, key, owner, ttl);
    } catch (error) {
      // Under REPEATABLE READ or SERIALIZABLE as the connection's default isolation, a caller
      // that loses the race on a row fails with a serialization error (40001) instead of
      // finding it taken. Either way someone else got the key: report "not acquired".
      if (isSerializationFailure(error)) return { acquired: false };

      throw error;
    }
  }

  private async tryAcquire(
    sql: SQL,
    key: string,
    owner: string,
    ttl: number,
  ): Promise<LockAcquireResult> {
    // Concurrent callers on one key serialize on its row: the first inserts (or takes the
    // expired row), the others then see a live lease, the WHERE fails, and no row returns.
    const rows = await sql<Array<{ fencing_token: string | number | bigint }>>`
      insert into ${sql(this.table.join('.'))} as l (key, owner, fencing_token, expires_at)
      values (
        ${key}, ${owner}, nextval(${this.sequence}::regclass),
        clock_timestamp() + ${ttl}::float8 * interval '1 millisecond'
      )
      on conflict (key) do update
        set owner = excluded.owner,
            fencing_token = greatest(excluded.fencing_token, l.fencing_token + 1),
            expires_at = excluded.expires_at
        where l.owner is null or l.expires_at <= clock_timestamp()
      returning fencing_token`;
    const row = rows[0];

    if (!row) return { acquired: false };

    const token = Number(row.fencing_token);

    if (!Number.isSafeInteger(token) || token < 1)
      throw new Error(
        `postgresLockStore: fencing token ${String(row.fencing_token)} is not a safe integer`,
      );

    return { acquired: true, fencingToken: token };
  }

  async renew(key: string, owner: string, ttl: number): Promise<boolean> {
    if (this.createTable) await this.init();

    const sql = this.sql;
    const rows = await sql`
      update ${sql(this.table.join('.'))}
         set expires_at = clock_timestamp() + ${ttl}::float8 * interval '1 millisecond'
       where key = ${key} and owner = ${owner} and expires_at > clock_timestamp()
      returning 1 as ok`;

    return rows.length > 0;
  }

  async release(key: string, owner: string): Promise<boolean> {
    if (this.createTable) await this.init();

    const sql = this.sql;
    // The row stays (owner null) so the next token for this key is still greater.
    const rows = await sql`
      update ${sql(this.table.join('.'))}
         set owner = null, expires_at = clock_timestamp()
       where key = ${key} and owner = ${owner} and expires_at > clock_timestamp()
      returning 1 as ok`;

    return rows.length > 0;
  }
}

/**
 * The Postgres store for `LocksModule.forRoot({ store })`. Uses SqlModule's connection
 * (`connection` picks a named one), else Bun's default `sql` client (`DATABASE_URL`).
 */
export function postgresLockStore(options: PostgresLockStoreFactoryOptions = {}): LockStoreFactory {
  const { sql, connection, ...storeOptions } = options;

  checkTable(storeOptions.table ?? 'bunavel_locks');

  return {
    kind: 'postgres',
    create(resolve) {
      const client = sql ?? resolve(SqlModule.token(connection));

      if (!client && connection !== undefined)
        throw new Error(
          `postgresLockStore: no SqlModule connection named "${connection}"; register it with SqlModule.forRoot({ name: '${connection}', ... })`,
        );

      return new PostgresLockStore(client ?? defaultSql, storeOptions);
    },
  };
}
