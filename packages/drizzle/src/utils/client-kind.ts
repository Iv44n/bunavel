import { Database } from 'bun:sqlite';
import { SQL } from 'bun';

/** Which Bun client a database runs on: decides the default driver, closing and pinging. */
export type ClientKind = 'postgres' | 'mysql' | 'sqlite' | 'bun-sqlite' | 'other';

export function clientKind(client: unknown): ClientKind {
  if (client instanceof Database) return 'bun-sqlite';

  if (client instanceof SQL) {
    const adapter = (client.options as { adapter?: string }).adapter;

    if (adapter === 'mysql' || adapter === 'mariadb') return 'mysql';

    if (adapter === 'sqlite') return 'sqlite';

    return 'postgres';
  }

  return 'other';
}
