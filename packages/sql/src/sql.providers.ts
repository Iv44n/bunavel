import { SQL } from 'bun';
import type { SqlOptions } from './interfaces/sql-options.interface';
import type { Sql } from './sql.constants';

// The resolved shutdown timeout per client. forRootAsync only knows it after its
// factory runs, so the manager reads it from here instead of from build().
export const closeTimeouts = new WeakMap<Sql, number>();

export async function connect(options: SqlOptions): Promise<Sql> {
  const { name: _name, verifyConnection = true, closeTimeout = 5, ...sqlOptions } = options;
  const sql = new SQL(sqlOptions as SQL.Options) as Sql;

  closeTimeouts.set(sql, closeTimeout);

  if (verifyConnection) {
    try {
      await sql`select 1`;
    } catch (error) {
      await sql.close().catch(() => {});
      throw new Error(
        `SqlModule: could not connect${options.name ? ` (${options.name})` : ''}: ${(error as Error).message}`,
        { cause: error },
      );
    }
  }

  return sql;
}
