import { SQL } from 'bun';
import { type Instrumentation, instrumentationHere } from '@bunavel/core/internal';
import type { SqlOptions } from './interfaces/sql-options.interface';
import type { Sql } from './sql.constants';
import { traceSql } from './utils/trace-sql';

// The resolved shutdown timeout per client. forRootAsync only knows it after its
// factory runs, so the manager reads it from here instead of from build().
export const closeTimeouts = new WeakMap<Sql, number>();

/**
 * Opens the client (traced: see traceSql()). `source` is the app's instrumentation, looked up
 * where the provider is built, before any await loses it.
 */
export async function connect(
  options: SqlOptions,
  source: () => Instrumentation | undefined = instrumentationHere(),
): Promise<Sql> {
  const { name: _name, verifyConnection = true, closeTimeout = 5, ...sqlOptions } = options;
  const raw = new SQL(sqlOptions as SQL.Options);
  const sql = traceSql(raw, source) as Sql;

  closeTimeouts.set(sql, closeTimeout);

  if (verifyConnection) {
    try {
      await raw`select 1`;
    } catch (error) {
      await raw.close().catch(() => {});
      throw new Error(
        `SqlModule: could not connect${options.name ? ` (${options.name})` : ''}: ${(error as Error).message}`,
        { cause: error },
      );
    }
  }

  return sql;
}
