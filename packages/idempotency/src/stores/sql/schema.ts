import type { SQL } from 'bun';
import {
  bigintType,
  createTableTail,
  detectDialect,
  isSqlDialect,
  quoteIdentifier,
  splitTableName,
  type SqlDialectName,
} from '@bunavel/store-kit';

export type { SqlDialectName };

/** The dialect of a Bun SQL client, from the adapter its URL or options chose. */
export function dialectOf(sql: SQL, where: string): SqlDialectName {
  return detectDialect(
    sql,
    (adapter) => new TypeError(`${where}: unsupported Bun.sql adapter "${adapter}"`),
  );
}

/** A table name, checked: `name`, or `schema.name` on Postgres. */
export function checkTable(dialect: SqlDialectName, table: string, where: string): string[] {
  const max = dialect === 'postgres' ? 2 : 1;
  const parts = splitTableName(table, max, 48);

  if (!parts)
    throw new TypeError(
      `${where}: table must be ${max === 2 ? '"name" or "schema.name"' : '"name"'} (letters, digits, _), got ${String(table)}`,
    );

  return parts;
}

export const quote = (dialect: SqlDialectName, parts: string[]): string =>
  quoteIdentifier(dialect, parts.join('.'));

/** The idempotency table's DDL: `create ... if not exists`, so a rerun is harmless. */
export function idempotencyDdl(dialect: SqlDialectName, table: string): string[] {
  const parts = checkTable(dialect, table, 'idempotencySchemaSql');
  const t = quote(dialect, parts);
  const idx = quote(dialect, [`${parts.at(-1)!}_expires_idx`]);
  const mysql = dialect === 'mysql';
  const big = bigintType(dialect);
  const int = dialect === 'sqlite' ? 'integer' : 'int';
  const bytes = dialect === 'postgres' ? 'bytea' : mysql ? 'longblob' : 'blob';
  const key = mysql ? 'varchar(64) collate utf8mb4_bin' : 'varchar(64)';
  const tail = createTableTail(dialect);

  return [
    `create table if not exists ${t} (
  idem_key ${key} not null primary key,
  fingerprint varchar(255) not null,
  state varchar(8) not null,
  token varchar(64) not null,
  expires_at ${big} not null,
  status ${int},
  status_text varchar(255),
  headers text,
  body ${bytes},
  created_at ${big} not null${mysql ? `,\n  key ${idx} (expires_at)` : ''}
)${tail}`,
    ...(mysql ? [] : [`create index if not exists ${idx} on ${t} (expires_at)`]),
  ];
}

/**
 * The DDL of the idempotency table for your own migrations, every statement ending in `;`.
 * Pass the same `table` as the store.
 */
export function idempotencySchemaSql(
  dialect: SqlDialectName,
  options: { table?: string } = {},
): string {
  if (!isSqlDialect(dialect))
    throw new TypeError(
      `idempotencySchemaSql: dialect must be postgres, mysql or sqlite, got ${String(dialect)}`,
    );

  return idempotencyDdl(dialect, options.table ?? 'bunavel_idempotency_keys')
    .map((s) => `${s};`)
    .join('\n');
}
