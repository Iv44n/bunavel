import { sql as defaultSql, type SQL } from 'bun';
import type { WorkflowDialectName } from '../../workflows.types';
import type { WorkflowDialect } from './dialect.interface';
import { mysqlDialect } from './mysql.dialect';
import { postgresDialect } from './postgres.dialect';
import { sqliteDialect } from './sqlite.dialect';

export const DIALECTS: Record<WorkflowDialectName, WorkflowDialect> = {
  postgres: postgresDialect,
  mysql: mysqlDialect,
  sqlite: sqliteDialect,
};

/** The dialect of a Bun SQL client, from the adapter its URL or options chose. */
export function dialectOf(sql: SQL): WorkflowDialect {
  const adapter = (sql as { options?: { adapter?: string } }).options?.adapter ?? 'postgres';

  if (adapter === 'mariadb') return mysqlDialect;

  const dialect = DIALECTS[adapter as WorkflowDialectName];

  if (!dialect) throw new Error(`WorkflowsModule: unsupported Bun.sql adapter "${adapter}"`);

  return dialect;
}

/** The store's client: given, SqlModule's (by name), or Bun's default `sql`. */
export function resolveSql(
  explicit: SQL | undefined,
  connection: string | undefined,
  fromModule: SQL | undefined,
): SQL {
  if (explicit) return explicit;

  if (fromModule) return fromModule;

  if (connection !== undefined)
    throw new Error(
      `WorkflowsModule: no SqlModule connection named "${connection}"; register it with SqlModule.forRoot({ name: '${connection}', ... })`,
    );

  return defaultSql;
}
