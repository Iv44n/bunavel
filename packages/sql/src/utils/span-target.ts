import type { SQL } from 'bun';
import type { SqlSpanTarget } from '../interfaces/sql-span-target.interface';

/** `db.system.name` per Bun.sql adapter. */
const SYSTEMS: Record<string, string> = {
  postgres: 'postgresql',
  postgresql: 'postgresql',
  mysql: 'mysql',
  mariadb: 'mariadb',
  sqlite: 'sqlite',
};

interface ResolvedOptions {
  adapter?: string;
  hostname?: string;
  port?: number | string;
  database?: string;
  path?: string;
}

/**
 * The span attributes of a Bun.sql client, from its resolved options: the system, the
 * database name (none for SQLite) and the server (none for SQLite or a Unix socket). Never
 * credentials.
 */
export function spanTargetOf(sql: SQL): SqlSpanTarget {
  const o = ((sql as { options?: ResolvedOptions }).options ?? {}) as ResolvedOptions;
  const adapter = o.adapter ?? 'postgres';
  const system = SYSTEMS[adapter] ?? adapter;
  const server = system !== 'sqlite';
  // A Unix socket has no server address, but still a database.
  const remote = server && !o.path;
  const port = typeof o.port === 'string' ? Number(o.port) : o.port;

  return {
    system,
    numbered: system === 'postgresql',
    attributes: {
      'db.system.name': system,
      'db.namespace': server && o.database ? o.database : undefined,
      'server.address': remote && o.hostname ? o.hostname.replace(/^\[|\]$/g, '') : undefined,
      'server.port': remote && Number.isFinite(port) ? port : undefined,
    },
  };
}
