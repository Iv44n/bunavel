import { SQL } from 'bun';
import { join } from 'node:path';
import { runMigrations } from '../../src/database/migrate';

export const PG_URL = process.env.TEST_PG_URL;

// The process id keeps two runs at once apart.
const NAME = `example_ecommerce_test_${process.pid}`;
let database: Promise<string> | undefined;
let keepForRun = false;

/**
 * The test database on the TEST_PG_URL server: created and migrated on first use, then shared
 * by every test file of the run.
 */
export function testDatabaseUrl(): Promise<string> {
  database ??= create();

  return database;
}

/** Called by test/setup.ts: keep the database until `dropTestDatabase()` at the end. */
export function keepTestDatabaseForRun(): void {
  keepForRun = true;
}

/** A test file is done with the database: drops it, unless the run keeps it. */
export async function releaseTestDatabase(): Promise<void> {
  if (!keepForRun) await dropTestDatabase();
}

export async function dropTestDatabase(): Promise<void> {
  if (!database) return;

  database = undefined;
  await admin(`drop database if exists ${NAME} with (force)`);
}

async function create(): Promise<string> {
  await admin(`drop database if exists ${NAME} with (force)`);
  await admin(`create database ${NAME}`);

  const url = new URL(PG_URL!);

  url.pathname = `/${NAME}`;
  // The same migrations production runs, so the tests see the real schema.
  await runMigrations(url.href, join(import.meta.dir, '../../drizzle'));

  return url.href;
}

async function admin(statement: string): Promise<void> {
  const sql = new SQL(PG_URL!, { max: 1 });

  try {
    await sql.unsafe(statement);
  } finally {
    await sql.close();
  }
}

/** Puts back an environment variable a test changed, or removes it when it wasn't set. */
export function restoreEnv(name: string, value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}
