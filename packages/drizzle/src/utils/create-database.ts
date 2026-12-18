import { SQL } from 'bun';
import { type Instrumentation, instrumentationHere } from '@bunavel/core/internal';
import { traceSql } from '@bunavel/sql';
import type { DrizzleDatabase, DrizzleFactory } from '../drizzle.types';
import type { DrizzleModuleOptions } from '../interfaces/drizzle-module-options.interface';
import { clientKind } from './client-kind';
import { closeClient } from './close-client';
import { guardSqliteTransaction } from './guard-sqlite-transaction';
import { loadDriver } from './load-driver';
import { markOwnership } from './ownership';
import { pingClient } from './ping-client';

type Driver = (config: Record<string, unknown>) => DrizzleDatabase;
type Source = () => Instrumentation | undefined;

/** A Bun.sql client traced (see traceSql()); any other client (bun:sqlite) as is. */
function traced<T>(client: T, source: Source): T {
  return client instanceof SQL ? (traceSql(client, source) as T) : client;
}

/**
 * Builds the database from validated options. `borrowed` is the `@bunavel/sql` client when
 * `sql` is set. Records whether the module owns the client, for the connection manager, and
 * guards `transaction()` on a bun:sqlite database it built. A Bun.sql client it opens or is
 * given is traced, so its queries get spans under a TelemetryModule tracer.
 */
export async function createDatabase(
  options: DrizzleModuleOptions,
  borrowed: SQL | undefined,
  name: string,
): Promise<DrizzleDatabase> {
  // Read before the first await loses the app being built.
  const source = instrumentationHere();
  const db = await build(options, borrowed, `DrizzleModule(${name})`, source);

  if (options.db === undefined && clientKind(db.$client) === 'bun-sqlite')
    guardSqliteTransaction(db, name);

  return db;
}

async function build(
  options: DrizzleModuleOptions,
  borrowed: SQL | undefined,
  where: string,
  source: Source,
): Promise<DrizzleDatabase> {
  const closeTimeout = options.closeTimeout ?? 5;

  if (options.db) {
    markOwnership(options.db, { owned: options.autoCloseConnection ?? false, closeTimeout });

    return options.db;
  }

  const config = driverConfig(options);

  if (options.connection !== undefined) {
    const db = await openOwned(options, config, where, source);

    markOwnership(db, { owned: options.autoCloseConnection ?? true, closeTimeout });

    return db;
  }

  const given = options.sql !== undefined ? borrowed : options.client;
  const client = given && traced(given, source);

  if (!client)
    throw new Error(
      `${where}: sql must be given to forRootAsync() itself, not returned by its factory` +
        ' (the bunavel/sql connection is injected before the factory runs)',
    );

  const driver = await driverFor(options.drizzle, client, where);
  const db = construct(driver, { ...config, client }, where);
  const owned = options.sql === undefined && (options.autoCloseConnection ?? false);

  markOwnership(db, { owned, closeTimeout });

  return db;
}

async function openOwned(
  options: DrizzleModuleOptions,
  config: Record<string, unknown>,
  where: string,
  source: Source,
): Promise<DrizzleDatabase> {
  let db: DrizzleDatabase;
  let client: unknown;

  if (options.drizzle) {
    // The driver opens its own client, the way it reads `connection`.
    db = (options.drizzle as unknown as Driver)({ ...config, connection: options.connection });
    client = db.$client;
  } else {
    // No driver given: open Bun.sql, whose URL picks the adapter, and its driver with it.
    client = traced(await openSql(options.connection!), source);

    try {
      db = construct(await driverFor(undefined, client, where), { ...config, client }, where);
    } catch (error) {
      await closeClient(client, 0).catch(() => {});
      throw error;
    }
  }

  if (options.verifyConnection !== false) {
    try {
      await pingClient(client);
    } catch (error) {
      await closeClient(client, 0).catch(() => {});
      throw new Error(`${where}: could not connect: ${(error as Error).message}`, {
        cause: error,
      });
    }
  }

  return db;
}

/**
 * Opens Bun.sql for `connection`. A SQLite client gets `safeIntegers: true` unless the options
 * set it: Drizzle's v1 Bun.sql SQLite driver refuses one without it (integers past 2^53 would
 * lose precision).
 */
async function openSql(connection: string | SQL.Options): Promise<SQL> {
  const sql = new SQL(connection as SQL.Options);

  if (clientKind(sql) !== 'sqlite') return sql;

  if (typeof connection === 'object' && 'safeIntegers' in connection) return sql;

  await sql.close();

  return typeof connection === 'string'
    ? new SQL(connection, { safeIntegers: true })
    : new SQL({ ...connection, safeIntegers: true } as SQL.Options);
}

/** Calls the driver, naming the database in its errors (a missing `safeIntegers`...). */
function construct(
  driver: Driver,
  config: Record<string, unknown>,
  where: string,
): DrizzleDatabase {
  try {
    return driver(config);
  } catch (error) {
    const message = (error as Error).message ?? String(error);
    const hint = /safeIntegers/.test(message)
      ? " Set safeIntegers: true where the client is created (SqlModule.forRoot({ adapter: 'sqlite', ..., safeIntegers: true }) for `sql`)."
      : '';

    throw new Error(`${where}: drizzle() refused the client: ${message}${hint}`, { cause: error });
  }
}

async function driverFor(
  given: DrizzleFactory | undefined,
  client: unknown,
  where: string,
): Promise<Driver> {
  return (given ?? (await loadDriver(clientKind(client), where))) as unknown as Driver;
}

/** The options Drizzle's `drizzle()` takes, without unset keys. */
function driverConfig(options: DrizzleModuleOptions): Record<string, unknown> {
  const config: Record<string, unknown> = { ...options.config };

  for (const key of ['schema', 'relations', 'logger', 'casing'] as const)
    if (options[key] !== undefined) config[key] = options[key];

  return config;
}
