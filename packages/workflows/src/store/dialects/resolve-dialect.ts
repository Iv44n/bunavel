import type { SQL } from 'bun';
import { detectDialect } from '@bunavel/store-kit';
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
  return DIALECTS[
    detectDialect(
      sql,
      (adapter) => new Error(`WorkflowsModule: unsupported Bun.sql adapter "${adapter}"`),
    )
  ];
}
