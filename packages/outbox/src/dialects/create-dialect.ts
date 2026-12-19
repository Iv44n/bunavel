import type { SQL } from 'bun';
import { detectDialect } from '@bunavel/store-kit';
import type { OutboxDialect } from '../interfaces/outbox-dialect.interface';
import type { OutboxDialectName } from '../outbox.types';
import { mysqlDialect } from './mysql.dialect';
import { postgresDialect } from './postgres.dialect';
import { sqliteDialect } from './sqlite.dialect';

const DIALECTS: Record<OutboxDialectName, OutboxDialect> = {
  postgres: postgresDialect,
  mysql: mysqlDialect,
  sqlite: sqliteDialect,
};

/** The dialect of a Bun SQL client, from the adapter its URL or options chose. */
export function dialectOf(sql: SQL): OutboxDialect {
  return DIALECTS[
    detectDialect(
      sql,
      (adapter) => new Error(`OutboxModule: unsupported Bun.sql adapter "${adapter}"`),
    )
  ];
}

/** The dialect named `name`, or undefined. */
export function dialectNamed(name: OutboxDialectName): OutboxDialect | undefined {
  return DIALECTS[name];
}
