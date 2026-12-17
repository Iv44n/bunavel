import type { SQL } from 'bun';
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
  const adapter = (sql as { options?: { adapter?: string } }).options?.adapter ?? 'postgres';

  if (adapter === 'mariadb') return mysqlDialect;

  const dialect = DIALECTS[adapter as OutboxDialectName];

  if (!dialect) throw new Error(`OutboxModule: unsupported Bun.sql adapter "${adapter}"`);

  return dialect;
}

/** The dialect named `name`, or undefined. */
export function dialectNamed(name: OutboxDialectName): OutboxDialect | undefined {
  return DIALECTS[name];
}
