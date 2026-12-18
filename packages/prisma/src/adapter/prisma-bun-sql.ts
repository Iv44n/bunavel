import { SQL } from 'bun';
import { type Instrumentation, instrumentationHere } from '@bunavel/core/internal';
import { traceSql } from '@bunavel/sql';
import { ADAPTER_NAME, BunSqlQueryable, BunSqlTransaction } from './bun-sql-queryable';
import {
  DriverAdapterError,
  type IsolationLevel,
  type SqlDriverAdapter,
  type Transaction,
} from './driver-adapter.types';
import { rethrow } from './map-error';
import { transactionSlots } from './transaction-slot';

/** `new PrismaBunSql(client, options)`. */
export interface PrismaBunSqlOptions {
  /** The Postgres schema Prisma's queries name (`schemaName`). Default: the search path's. */
  schema?: string;
  /**
   * Close the client when Prisma disconnects. Default: true for a URL or options (the adapter
   * opened the client), false for a `SQL` you pass in.
   */
  closeClient?: boolean;
  /** Seconds to wait for queries in flight when closing the client. Default 5. */
  closeTimeout?: number;
}

const LEVELS = new Set(['READ UNCOMMITTED', 'READ COMMITTED', 'REPEATABLE READ', 'SERIALIZABLE']);

// Thrown inside sql.begin() to roll back when Prisma asks to; never seen outside.
const ROLLBACK = Symbol('rollback');

class PrismaBunSqlAdapter extends BunSqlQueryable implements SqlDriverAdapter {
  constructor(
    sql: SQL,
    private readonly options: PrismaBunSqlOptions,
    private readonly owned: boolean,
  ) {
    super(sql);
  }

  async executeScript(script: string): Promise<void> {
    try {
      await this.sql.unsafe(script).simple();
    } catch (error) {
      rethrow(error);
    }
  }

  async startTransaction(isolationLevel?: IsolationLevel): Promise<Transaction> {
    if (isolationLevel && !LEVELS.has(isolationLevel))
      throw new DriverAdapterError({ kind: 'InvalidIsolationLevel', level: isolationLevel });

    const slot = transactionSlots.getStore();
    let settle!: (commit: boolean) => void;
    const outcome = new Promise<boolean>((resolve) => (settle = resolve));
    const { promise: opened, resolve: open } = Promise.withResolvers<SQL>();
    const done = this.sql
      .begin(async (tx) => {
        if (isolationLevel) await tx.unsafe(`SET TRANSACTION ISOLATION LEVEL ${isolationLevel}`);

        open(tx);

        if (!(await outcome)) throw ROLLBACK;
      })
      .then(
        () => undefined,
        (error: unknown) => {
          if (error !== ROLLBACK) throw error;
        },
      );
    // BEGIN (or SET TRANSACTION) failed: no handle will come.
    const tx = await Promise.race([opened, done.then(() => opened)]).catch(rethrow);

    if (slot) slot.sql = tx;

    return new BunSqlTransaction(tx, async (commit) => {
      settle(commit);
      await done.catch(rethrow);
    });
  }

  getConnectionInfo() {
    return { schemaName: this.options.schema, supportsRelationJoins: true };
  }

  async dispose(): Promise<void> {
    if (this.owned) await this.sql.close({ timeout: this.options.closeTimeout ?? 5 });
  }
}

/**
 * A Prisma 7 driver adapter on Bun.sql (Postgres), so Prisma runs on Bun's own driver instead
 * of `pg`:
 *
 *   new PrismaClient({ adapter: new PrismaBunSql(process.env.DATABASE_URL) })
 *   new PrismaClient({ adapter: new PrismaBunSql(sql) }) // a Bun.SQL you opened, left open
 *
 * `PrismaModule.forRoot({ sql: 'default' })` builds one on SqlModule's pool, so Prisma, raw
 * Bun.sql and the outbox share connections, and an interactive transaction is a Bun.sql
 * `sql.begin()` transaction (`host.sql`, `Outbox.add(host.tx)`).
 */
export class PrismaBunSql {
  readonly provider = 'postgres' as const;
  readonly adapterName = ADAPTER_NAME;
  private readonly client: SQL | undefined;
  private readonly config: string | SQL.Options | undefined;
  /** The app whose tracer gets the queries' spans: the one being built, else the current call's. */
  private readonly source: () => Instrumentation | undefined = instrumentationHere();

  constructor(
    client: SQL | string | SQL.Options,
    private readonly options: PrismaBunSqlOptions = {},
  ) {
    if (client instanceof SQL) this.client = client;
    else this.config = client;
  }

  /** Called by Prisma on `$connect()` (or the first query). */
  async connect(): Promise<SqlDriverAdapter> {
    const owned = !this.client;
    // Traced, so Prisma's queries get spans under a TelemetryModule tracer.
    const sql = traceSql(this.client ?? new SQL(this.config as SQL.Options), this.source);
    const adapter = (sql.options as { adapter?: string }).adapter ?? 'postgres';

    if (adapter !== 'postgres' && adapter !== 'postgresql') {
      if (owned) await sql.close();

      throw new TypeError(`PrismaBunSql supports Postgres only, got a ${adapter} connection`);
    }

    return new PrismaBunSqlAdapter(sql, this.options, this.options.closeClient ?? owned);
  }
}
