import type { SQL } from 'bun';
import { columnTypeOf, mapArg, normalizeValue, type JsonBinder } from './conversion';
import { castJsonText } from './json-casts';
import type { SqlQuery, SqlResultSet, Transaction } from './driver-adapter.types';
import { rethrow } from './map-error';

/** The name Prisma reports for this adapter (in errors, for instance). */
export const ADAPTER_NAME = '@bunavel/prisma';

interface Column {
  name: string;
  type: number;
}

/** Runs Prisma's queries on a Bun.sql handle: the pool, or a `sql.begin()` transaction. */
export class BunSqlQueryable {
  readonly provider = 'postgres' as const;
  readonly adapterName = ADAPTER_NAME;

  constructor(readonly sql: SQL) {}

  async queryRaw(query: SqlQuery): Promise<SqlResultSet> {
    let rows: unknown[][];

    try {
      const args = this.args(query);

      rows = await this.sql.unsafe(castJsonText(query.sql, args), args).values();
    } catch (error) {
      rethrow(error);
    }

    // Bun.sql sets `columns` (name and type OID) on a Postgres result, even with no rows.
    const columns = ((rows as { columns?: Column[] | null }).columns ?? []) as Column[];
    const oids = columns.map((c) => c.type);
    const columnTypes = oids.map(columnTypeOf);

    for (const row of rows)
      for (let i = 0; i < oids.length; i++) row[i] = normalizeValue(oids[i]!, row[i]);

    return { columnNames: columns.map((c) => c.name), columnTypes, rows };
  }

  async executeRaw(query: SqlQuery): Promise<number> {
    try {
      const args = this.args(query);
      const result = await this.sql.unsafe(castJsonText(query.sql, args), args);

      return (result as { count?: number }).count ?? 0;
    } catch (error) {
      rethrow(error);
    }
  }

  private args(query: SqlQuery): unknown[] {
    const bind: JsonBinder = {
      json: (value) => this.sql.json(value),
      array: (values, type) => this.sql.array(values, type),
    };

    return query.args.map((arg, i) => mapArg(arg, query.argTypes[i], bind));
  }
}

/**
 * One Prisma interactive transaction, held open inside Bun's `sql.begin()` callback until
 * Prisma commits or rolls back. Prisma's `$transaction()` drives it: it calls `commit()` or
 * `rollback()` (no `COMMIT` statement of its own: `usePhantomQuery`), and nested
 * `$transaction()` calls use the savepoint methods.
 */
export class BunSqlTransaction extends BunSqlQueryable implements Transaction {
  readonly options = { usePhantomQuery: true };

  constructor(
    sql: SQL,
    private readonly settle: (commit: boolean) => Promise<void>,
  ) {
    super(sql);
  }

  commit(): Promise<void> {
    return this.settle(true);
  }

  rollback(): Promise<void> {
    return this.settle(false);
  }

  async createSavepoint(name: string): Promise<void> {
    await this.statement(`SAVEPOINT ${name}`);
  }

  async rollbackToSavepoint(name: string): Promise<void> {
    await this.statement(`ROLLBACK TO SAVEPOINT ${name}`);
  }

  async releaseSavepoint(name: string): Promise<void> {
    await this.statement(`RELEASE SAVEPOINT ${name}`);
  }

  private statement(sql: string): Promise<number> {
    return this.executeRaw({ sql, args: [], argTypes: [] });
  }
}
