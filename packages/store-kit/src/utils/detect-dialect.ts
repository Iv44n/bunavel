import type { SQL } from 'bun';
import type { SqlDialectName } from '../store-kit.types';
import { adapterOf } from './adapter-of';

/**
 * The dialect of a Bun SQL client: MariaDB speaks `mysql`, and a client that names no adapter is
 * Postgres (Bun's default). Any other adapter fails with `unsupported(adapter)`, so each store
 * names itself in the error.
 */
export function detectDialect(sql: SQL, unsupported: (adapter: string) => Error): SqlDialectName {
  const adapter = adapterOf(sql) ?? 'postgres';

  if (adapter === 'mariadb' || adapter === 'mysql') return 'mysql';

  if (adapter === 'postgres' || adapter === 'sqlite') return adapter;

  throw unsupported(adapter);
}
