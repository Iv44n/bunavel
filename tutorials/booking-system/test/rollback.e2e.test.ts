import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { getTransactionHostToken } from 'bunavel/drizzle';
import { request } from 'bunavel/testing';
import { eq } from 'drizzle-orm';
import type { Db } from '../src/database/db';
import { users } from '../src/database/schema';
import { PG_URL, STAFF, inRollback, startApp, type TestApp } from './support/app';

describe.skipIf(!PG_URL)('inRollback() (TEST_PG_URL)', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await startApp();
  });

  afterAll(() => t?.close());

  const byEmail = (email: string) => t.db.select().from(users).where(eq(users.email, email));

  test('what a request writes inside it is visible there, and gone afterwards', async () => {
    const body = { email: 'rollback@example.com', password: 'rollback-password-1' };

    await inRollback(t.app, async () => {
      await request(t.app).post('/auth/register').send(body).expect(201);
      expect(await byEmail(body.email)).toHaveLength(1);
    });

    expect(await byEmail(body.email)).toHaveLength(0);
  });

  test('a failing test still rolls back, and its error comes through', async () => {
    const email = 'failing@example.com';
    const run = inRollback(t.app, async () => {
      await t.db.insert(users).values({ email, passwordHash: 'x' });
      throw new Error('assertion failed');
    });

    await expect(run).rejects.toThrow('assertion failed');
    expect(await byEmail(email)).toHaveLength(0);
  });

  test('a test that never finishes is rolled back at its timeout', async () => {
    const email = 'stuck@example.com';
    const run = inRollback(
      t.app,
      async () => {
        await t.db.insert(users).values({ email, passwordHash: 'x' });
        await new Promise(() => {}); // never settles
      },
      { timeout: 300 },
    );

    await expect(run).rejects.toThrow('Test ran past 300 ms');
    expect(await byEmail(email)).toHaveLength(0);
  });

  test('a test stuck on a lock fails at the lock timeout and lets go of its own', async () => {
    const host = t.app.get(getTransactionHostToken<Db>());
    const email = 'locked@example.com';
    let releaseLock!: () => void;
    let locked!: () => void;
    const lockTaken = new Promise<void>((resolve) => (locked = resolve));

    // Another connection takes the staff row's lock and keeps it until released.
    const holder = host.withoutTransaction(() =>
      t.db.transaction(async (tx) => {
        await tx.select().from(users).where(eq(users.email, STAFF.email)).for('update');
        locked();
        await new Promise<void>((resolve) => (releaseLock = resolve));
      }),
    );

    await lockTaken;

    const run = inRollback(t.app, async () => {
      await t.db.insert(users).values({ email, passwordHash: 'x' });
      await t.db.select().from(users).where(eq(users.email, STAFF.email)).for('update');
    });

    expect(await run.catch((error: Error) => String(error.cause))).toContain('lock timeout');
    releaseLock();
    await holder;
    expect(await byEmail(email)).toHaveLength(0);
  });
});
