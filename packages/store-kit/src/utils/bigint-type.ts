import type { SqlDialectName } from '../store-kit.types';

/** The type of an epoch-ms column: `integer` on SQLite (64-bit there), `bigint` elsewhere. */
export function bigintType(dialect: SqlDialectName): string {
  return dialect === 'sqlite' ? 'integer' : 'bigint';
}
