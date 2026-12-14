import { SQL } from 'bun';
import { getTransactionHostToken } from 'bunavel/drizzle';
import type { TestingModule } from 'bunavel/testing';
import { sql } from 'drizzle-orm';
import type { Db } from '../../src/database/db';
import { runMigrations } from '../../src/database/migrate';

export const PG_URL = process.env.TEST_PG_URL;

// Found from this file, so the tests run from the app folder and from the repository root alike.
const MIGRATIONS = `${import.meta.dir}/../../drizzle`;

let databases = 0;

export interface TestDatabase {
  url: string;
  drop(): Promise<void>;
}

/**
 * A new database on the TEST_PG_URL server, with the migrations applied. Each test app gets
 * one (`bootApp()`) and drops it when it closes; the process id and a counter keep files and
 * runs apart.
 */
export async function createTestDatabase(): Promise<TestDatabase> {
  const name = `tutorial_multi_tenant_${process.pid}_${++databases}`;
  const url = new URL(PG_URL!);

  await admin(`drop database if exists ${name} with (force)`);
  await admin(`create database ${name}`);
  url.pathname = `/${name}`;
  await runMigrations(url.href, MIGRATIONS);

  return { url: url.href, drop: () => admin(`drop database if exists ${name} with (force)`) };
}

async function admin(statement: string): Promise<void> {
  const client = new SQL(PG_URL!);

  try {
    await client.unsafe(statement);
  } finally {
    await client.close();
  }
}

class RolledBack extends Error {}

class TestTimedOut extends Error {}

/**
 * Runs `fn` inside a transaction that always rolls back. Every query the app makes in `fn`
 * goes through the injected Drizzle database, which joins the transaction, so nothing the test
 * writes outlives it. `@Transactional()` methods join it too, so code that relies on its own
 * transaction committing or rolling back (or on several connections) needs a committed test.
 *
 * A test that throws or runs past `timeout` still rolls back and gives its connection back to
 * the pool: no statement in it may wait longer than the statement timeout, so a test stuck on a
 * lock fails on its own instead of holding its locks while the next tests wait for them.
 * At the deadline, what the test did so far is rolled back. Work it left running carries on
 * outside the transaction, so what it writes after that can commit to the file's database:
 * only ever after a test that has already failed.
 */
export async function inRollback(
  app: TestingModule,
  fn: () => Promise<void>,
  { timeout = 4_000 } = {},
): Promise<void> {
  const host = app.get(getTransactionHostToken<Db>());
  let timer: Timer | undefined;

  try {
    await host.withTransaction(async () => {
      await host.tx.execute(sql`set local lock_timeout = '2s'`);
      await host.tx.execute(sql`set local statement_timeout = '3s'`);

      const deadline = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new TestTimedOut(`Test ran past ${timeout} ms`)), timeout);
      });

      await Promise.race([fn(), deadline]);
      throw new RolledBack();
    });
  } catch (error) {
    if (!(error instanceof RolledBack)) throw error;
  } finally {
    clearTimeout(timer);
  }
}
