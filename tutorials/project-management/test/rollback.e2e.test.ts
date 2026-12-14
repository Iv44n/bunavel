import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { getTransactionHostToken } from 'bunavel/drizzle';
import type { TestingModule } from 'bunavel/testing';
import { eq } from 'drizzle-orm';
import type { Db } from '../src/database/db';
import { users } from '../src/database/schema';
import { PG_URL, bootApp, inRollback, signUp, type TestUser } from './support/app';

describe.skipIf(!PG_URL)('inRollback() (TEST_PG_URL)', () => {
  let app: TestingModule;
  let db: Db;
  let close: () => Promise<void>;
  let olive: TestUser;

  beforeAll(async () => {
    ({ app, db, close } = await bootApp());
    olive = await signUp(app, 'olive');
  });

  afterAll(() => close?.());

  const byEmail = (email: string) => db.select().from(users).where(eq(users.email, email));
  const user = (email: string) => ({ email, name: 'x', passwordHash: 'x' });

  test('what a request writes inside it is visible there, and gone afterwards', async () => {
    await inRollback(app, async () => {
      await signUp(app, 'rollback');
      expect(await byEmail('rollback@example.com')).toHaveLength(1);
    });

    expect(await byEmail('rollback@example.com')).toHaveLength(0);
  });

  test('a failing test still rolls back, and its error comes through', async () => {
    const run = inRollback(app, async () => {
      await db.insert(users).values(user('failing@example.com'));
      throw new Error('assertion failed');
    });

    await expect(run).rejects.toThrow('assertion failed');
    expect(await byEmail('failing@example.com')).toHaveLength(0);
  });

  test('a test that never finishes is rolled back at its timeout', async () => {
    const run = inRollback(
      app,
      async () => {
        await db.insert(users).values(user('stuck@example.com'));
        await new Promise(() => {}); // never settles
      },
      { timeout: 300 },
    );

    await expect(run).rejects.toThrow('Test ran past 300 ms');
    expect(await byEmail('stuck@example.com')).toHaveLength(0);
  });

  test('a test stuck on a lock fails at the lock timeout and lets go of its own', async () => {
    const host = app.get(getTransactionHostToken<Db>());
    let releaseLock!: () => void;
    let locked!: () => void;
    const lockTaken = new Promise<void>((resolve) => (locked = resolve));

    // Another connection takes Olive's row lock and keeps it until released.
    const holder = host.withoutTransaction(() =>
      db.transaction(async (tx) => {
        await tx.select().from(users).where(eq(users.id, olive.user.id)).for('update');
        locked();
        await new Promise<void>((resolve) => (releaseLock = resolve));
      }),
    );

    await lockTaken;

    const run = inRollback(app, async () => {
      await db.insert(users).values(user('locked@example.com'));
      await db.select().from(users).where(eq(users.id, olive.user.id)).for('update');
    });

    expect(await run.catch((error: Error) => String(error.cause))).toContain('lock timeout');
    releaseLock();
    await holder;
    expect(await byEmail('locked@example.com')).toHaveLength(0);
  });
});
