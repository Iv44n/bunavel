import { SQL } from 'bun';
import { inject } from '@bunavel/core';
import { SqlModule } from '@bunavel/sql';
import type {
  ExecutionOutcome,
  InstanceRecord,
  NewInstance,
  NewSignal,
} from '../interfaces/records.interface';
import type { SqlWorkflowStoreOptions } from '../interfaces/module-options.interface';
import { WORKFLOWS_OPTIONS } from '../workflows.constants';
import type { WorkflowDialectName } from '../workflows.types';
import { AdminStatements } from './admin-statements';
import { claimInstances, type ClaimRequest } from './claims';
import type { WorkflowDialect } from './dialects/dialect.interface';
import { DIALECTS, dialectOf, resolveSql } from './dialects/resolve-dialect';
import { bunExecutor, type RawExecutor } from './executor';
import { JournalStatements } from './journal-statements';
import { migrations, migrationsTable } from './migrations';
import { checkSchema, migrate } from './migrator';
import { saveOutcome } from './outcome';
import { RawStatements } from './raw-statements';
import { changed, decodeInstance } from './rows';
import { ScheduleStatements } from './schedule-statements';
import { tableNames, type TableNames } from './table-names';

/**
 * The workflow tables on one Bun SQL client (Postgres, MySQL or SQLite), or on a private
 * in-memory SQLite database (`store: 'memory'`). All times come from the engine's clock.
 */
export class SqlWorkflowStore {
  private readonly options = inject(WORKFLOWS_OPTIONS);
  private readonly config: SqlWorkflowStoreOptions =
    this.options.store === 'memory' ? {} : this.options.store;
  readonly memory = this.options.store === 'memory';
  readonly sql: SQL = this.memory
    ? new SQL(':memory:')
    : resolveSql(
        this.config.sql,
        this.config.connection,
        inject(SqlModule.token(this.config.connection), { optional: true }),
      );
  readonly dialect: WorkflowDialect = dialectOf(this.sql);
  readonly names: TableNames = tableNames(
    this.dialect.name,
    this.config.tablePrefix,
    this.config.schema,
  );
  /** Postgres NOTIFY channel workers LISTEN on. */
  readonly channel: string | undefined = this.dialect.supportsListen
    ? `${this.names.prefix}ready`.slice(0, 63)
    : undefined;
  readonly raw = new RawStatements(this.dialect, this.names, this.channel);
  readonly journal = new JournalStatements(this);
  readonly schedules = new ScheduleStatements(this);
  readonly admin = new AdminStatements(this);
  private ready: Promise<void> | undefined;

  /**
   * The DDL of every migration for `dialect`, for your migration tool: statements end in `;`
   * and record themselves in `<prefix>migrations`. Pass the same `tablePrefix`/`schema`.
   */
  static migrationSql(
    dialect: WorkflowDialectName,
    options: { tablePrefix?: string; schema?: string } = {},
  ): string {
    if (!DIALECTS[dialect])
      throw new TypeError(
        `migrationSql: dialect must be postgres, mysql or sqlite, got ${String(dialect)}`,
      );
    const n = tableNames(dialect, options.tablePrefix, options.schema);
    const out = [migrationsTable(dialect, n)];
    for (const m of migrations(dialect, n)) {
      out.push(...m.statements);
      out.push(
        `insert into ${n.quote(n.migrations)} (version, applied_at) values (${m.version}, 0)`,
      );
    }
    return out.map((s) => `${s};`).join('\n');
  }

  /**
   * Run `fn` outside the app's transactions. SQLite has one connection, so there it runs in a
   * `BEGIN IMMEDIATE` of its own, which waits for one the app has open instead of joining it.
   */
  exec<T>(fn: (sql: SQL) => Promise<T>): Promise<T> {
    if (this.dialect.name !== 'sqlite') return fn(this.sql);
    return this.dialect.transaction(this.sql, fn);
  }

  /** A store transaction (READ COMMITTED; IMMEDIATE on SQLite), retried on deadlocks. */
  async transaction<T>(fn: (tx: SQL) => Promise<T>): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.dialect.transaction(this.sql, fn);
      } catch (error) {
        if (attempt >= 5 || !this.dialect.isTransient(error)) throw error;
        await Bun.sleep(5 * attempt + Math.random() * 10);
      }
    }
  }

  onModuleInit(): Promise<void> {
    return this.init();
  }

  async onApplicationShutdown(): Promise<void> {
    if (this.memory) await this.sql.close({ timeout: 0 });
  }

  /** Migrate (or check the schema). Once; a failure can be retried. */
  init(): Promise<void> {
    return (this.ready ??= this.setUp().catch((error: unknown) => {
      this.ready = undefined;
      throw error;
    }));
  }

  private async setUp(): Promise<void> {
    await this.dialect.prepare?.(this.sql);
    if (this.memory || (this.config.migrate ?? process.env.NODE_ENV !== 'production'))
      await migrate(this.sql, this.dialect, this.names);
    else await checkSchema(this.sql, this.dialect, this.names);
  }

  /** Insert an instance (through `ex`, the app's transaction, or the store's client). */
  createInstance(
    row: NewInstance,
    ex?: RawExecutor,
  ): Promise<{ created: boolean; name: string; inputHash: string }> {
    const token = Bun.randomUUIDv7();
    if (ex) return this.raw.createInstance(ex, row, token);
    return this.exec((sql) => this.raw.createInstance(bunExecutor(sql), row, token));
  }

  async getInstance(id: string): Promise<InstanceRecord | undefined> {
    const rows = await this.exec(
      (sql) => sql`select * from ${sql(this.names.instances)} where id = ${id}`,
    );
    return rows[0] ? decodeInstance(rows[0]) : undefined;
  }

  claim(request: ClaimRequest): Promise<InstanceRecord[]> {
    return claimInstances(this, request);
  }

  /**
   * Extend the leases of these executions (each has its own token). Resolves the ones still
   * held, with their cancel flags.
   */
  async renew(tokens: string[], until: number): Promise<Array<{ token: string; cancel: boolean }>> {
    if (tokens.length === 0) return [];
    return this.exec(async (sql) => {
      const t = sql(this.names.instances);
      await sql`update ${t} set locked_until = ${until} where locked_by in ${sql(tokens)}`;
      const rows =
        await sql`select locked_by, cancel_requested from ${t} where locked_by in ${sql(tokens)}`;
      return [...rows].map((r: Record<string, unknown>) => ({
        token: String(r.locked_by),
        cancel: r.cancel_requested === 'cancel',
      }));
    });
  }

  /** Hand an instance back unchanged, runnable at `availableAt`. False if the lease was lost. */
  release(token: string, id: string, availableAt: number, now: number): Promise<boolean> {
    return this.exec(async (sql) => {
      const result = await sql`update ${sql(this.names.instances)}
          set locked_by = null, locked_until = null, available_at = ${availableAt}, updated_at = ${now}
        where id = ${id} and locked_by = ${token}`;
      return changed(result) > 0;
    });
  }

  /** End an execution: status, outcome, journal and waits in one guarded transaction. */
  save(token: string, record: InstanceRecord, o: ExecutionOutcome, now: number): Promise<boolean> {
    return saveOutcome(this, token, record, o, now);
  }

  /** Update an instance by the client (no lease involved). False when `where` didn't match. */
  async update(
    id: string,
    set: Record<string, unknown>,
    where: { statuses?: readonly string[]; unlocked?: number; token?: string } = {},
    tx?: SQL,
  ): Promise<boolean> {
    const run = async (sql: SQL) => {
      const statuses = where.statuses ? sql`and status in ${sql([...where.statuses])}` : sql``;
      const unlocked =
        where.unlocked !== undefined
          ? sql`and (locked_until is null or locked_until <= ${where.unlocked})`
          : sql``;
      const held = where.token !== undefined ? sql`and locked_by = ${where.token}` : sql``;
      const result = await sql`update ${sql(this.names.instances)} set ${sql(set)}
         where id = ${id} ${statuses} ${unlocked} ${held}`;
      return changed(result) > 0;
    };
    return tx ? run(tx) : this.exec(run);
  }

  /** Wake an instance (a child ended, it was cancelled): runnable now if it was suspended. */
  async wake(id: string, now: number, tx?: SQL): Promise<void> {
    if (!tx) return this.exec((sql) => this.wake(id, now, sql));
    const sql = tx;
    await sql`update ${sql(this.names.instances)} set wakes = wakes + 1, updated_at = ${now},
        available_at = case when status = 'suspended' then ${now} else available_at end
      where id = ${id}`;
  }

  insertSignal(s: NewSignal, now: number, ex?: RawExecutor): Promise<boolean> {
    const token = Bun.randomUUIDv7();
    if (ex) return this.raw.insertSignal(ex, s, token, now);
    // Its own transaction: the lock row (keyed signals) holds until the wake is written.
    return this.transaction((tx) => this.raw.insertSignal(bunExecutor(tx), s, token, now));
  }
}
