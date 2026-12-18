import type { DataSourceOptions } from 'typeorm';
import type { Attributes } from '@bunavel/core/internal';

/** `db.system.name` per TypeORM driver type. */
const SYSTEMS: Record<string, string> = {
  postgres: 'postgresql',
  'aurora-postgres': 'postgresql',
  cockroachdb: 'cockroachdb',
  mysql: 'mysql',
  'aurora-mysql': 'mysql',
  mariadb: 'mariadb',
  sqlite: 'sqlite',
  'better-sqlite3': 'sqlite',
  sqljs: 'sqlite',
  capacitor: 'sqlite',
  cordova: 'sqlite',
  expo: 'sqlite',
  'react-native': 'sqlite',
  nativescript: 'sqlite',
  mssql: 'microsoft.sql_server',
  oracle: 'oracle.db',
  sap: 'sap.hana',
  spanner: 'gcp.spanner',
  mongodb: 'mongodb',
};

const PORTS: Record<string, number> = {
  postgresql: 5432,
  cockroachdb: 26257,
  mysql: 3306,
  mariadb: 3306,
  'microsoft.sql_server': 1433,
  'oracle.db': 1521,
};

interface ConnectionFields {
  type: string;
  url?: string;
  host?: string;
  port?: number | string;
  database?: string;
}

/** A percent-encoded URL part, decoded (as is when it isn't valid encoding). */
function decoded(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
}

/**
 * The span attributes of a data source's queries, from its options: the system, the database
 * and the server (from `url`, else `host`/`port`; none for SQLite). Never credentials.
 */
export function typeormSpanTarget(options: DataSourceOptions): {
  system: string;
  attributes: Attributes;
} {
  const o = options as unknown as ConnectionFields;
  const system = SYSTEMS[o.type] ?? o.type;

  if (system === 'sqlite') return { system, attributes: { 'db.system.name': system } };

  let host = o.host;
  let port = o.port === undefined ? undefined : Number(o.port);
  let database = o.database;

  // As TypeORM reads them: a `url` wins over `host`, `port` and `database`.
  if (o.url) {
    try {
      const url = new URL(o.url);

      host = url.hostname.replace(/^\[|\]$/g, '') || host;
      port = url.port ? Number(url.port) : port;
      database = decoded(url.pathname.slice(1)) || database;
    } catch {}
  }

  return {
    system,
    attributes: {
      'db.system.name': system,
      'db.namespace': database,
      'server.address': host,
      'server.port': host === undefined ? undefined : (port ?? PORTS[system]),
    },
  };
}
