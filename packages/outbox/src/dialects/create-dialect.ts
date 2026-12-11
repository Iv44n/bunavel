import type { SQL } from 'bun';
import type { OutboxDialect } from '../interfaces/outbox-dialect.interface';
import type { OutboxDialectName } from '../outbox.types';
import { tableNames } from '../utils/table-names';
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

/**
 * The DDL of the outbox tables for your migrations, one statement per line group, ending in
 * `;`. Pass the same `table` / `inboxTable` as OutboxModule.
 */
export function outboxSchemaSql(
  dialect: OutboxDialectName,
  options: { table?: string; inboxTable?: string } = {},
): string {
  const d = DIALECTS[dialect];

  if (!d)
    throw new Error(
      `outboxSchemaSql: dialect must be postgres, mysql or sqlite, got ${String(dialect)}`,
    );

  const names = tableNames(
    dialect,
    options.table ?? 'outbox_messages',
    options.inboxTable ?? 'outbox_inbox',
  );

  return d
    .schema(names)
    .map((s) => `${s};`)
    .join('\n');
}
