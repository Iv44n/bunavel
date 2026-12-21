import type { SqlDialectName } from '../store-kit.types';

/** Epoch ms on the database's clock, per dialect. */
const NOW: Record<SqlDialectName, string> = {
  postgres: '(extract(epoch from clock_timestamp()) * 1000)::bigint',
  mysql: 'cast(unix_timestamp(current_timestamp(3)) * 1000 as signed)',
  // julianday() works on every SQLite (unixepoch('subsec') needs 3.42). Its clock is whole
  // milliseconds, but the day fraction isn't exact in a double: round, don't truncate.
  sqlite: "cast(round((julianday('now') - 2440587.5) * 86400000) as integer)",
};

/**
 * The database clock in epoch ms as SQL text, so instances with skewed clocks agree on expiry.
 * Use it as a fragment: `sql.unsafe(epochMsSql(dialect))`.
 */
export function epochMsSql(dialect: SqlDialectName): string {
  return NOW[dialect];
}
