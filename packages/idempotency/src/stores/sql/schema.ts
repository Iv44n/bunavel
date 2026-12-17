import type { SQL } from 'bun';

export type SqlDialectName = 'postgres' | 'mysql' | 'sqlite';

const IDENT = /^[A-Za-z_][A-Za-z0-9_]{0,47}$/;

/** The dialect of a Bun SQL client, from the adapter its URL or options chose. */
export function dialectOf(sql: SQL, where: string): SqlDialectName {
  const adapter = (sql as { options?: { adapter?: string } }).options?.adapter ?? 'postgres';

  if (adapter === 'mariadb' || adapter === 'mysql') return 'mysql';

  if (adapter === 'postgres' || adapter === 'sqlite') return adapter;

  throw new TypeError(`${where}: unsupported Bun.sql adapter "${adapter}"`);
}

/** A table name, checked: `name`, or `schema.name` on Postgres. */
export function checkTable(dialect: SqlDialectName, table: string, where: string): string[] {
  const parts = typeof table === 'string' ? table.split('.') : [];
  const max = dialect === 'postgres' ? 2 : 1;

  if (parts.length < 1 || parts.length > max || !parts.every((p) => IDENT.test(p)))
    throw new TypeError(
      `${where}: table must be ${max === 2 ? '"name" or "schema.name"' : '"name"'} (letters, digits, _), got ${String(table)}`,
    );

  return parts;
}

export const quote = (dialect: SqlDialectName, parts: string[]): string => {
  const q = dialect === 'mysql' ? '`' : '"';

  return parts.map((p) => `${q}${p}${q}`).join('.');
};

/** The idempotency table's DDL: `create ... if not exists`, so a rerun is harmless. */
export function idempotencyDdl(dialect: SqlDialectName, table: string): string[] {
  const parts = checkTable(dialect, table, 'idempotencySchemaSql');
  const t = quote(dialect, parts);
  const idx = quote(dialect, [`${parts.at(-1)!}_expires_idx`]);
  const mysql = dialect === 'mysql';
  const big = dialect === 'sqlite' ? 'integer' : 'bigint';
  const int = dialect === 'sqlite' ? 'integer' : 'int';
  const bytes = dialect === 'postgres' ? 'bytea' : mysql ? 'longblob' : 'blob';
  const key = mysql ? 'varchar(64) collate utf8mb4_bin' : 'varchar(64)';
  const tail = mysql ? ' engine=InnoDB default charset=utf8mb4' : '';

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
  if (dialect !== 'postgres' && dialect !== 'mysql' && dialect !== 'sqlite')
    throw new TypeError(
      `idempotencySchemaSql: dialect must be postgres, mysql or sqlite, got ${String(dialect)}`,
    );

  return idempotencyDdl(dialect, options.table ?? 'bunavel_idempotency_keys')
    .map((s) => `${s};`)
    .join('\n');
}
