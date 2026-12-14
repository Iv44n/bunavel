import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { getTransactionHostToken } from 'bunavel/drizzle';
import { testTransport } from 'bunavel/mail';
import { request, type TestingModule } from 'bunavel/testing';
import { eq } from 'drizzle-orm';
import type { Db } from '../src/database/db';
import { users } from '../src/database/schema';
import { PG_URL, bootApp, closeApp, dbOf, inRollback, signUp, type Session } from './support/app';

describe.skipIf(!PG_URL)('inRollback() (TEST_PG_URL)', () => {
  let app: TestingModule;
  let ada: Session;

  beforeAll(async () => {
    process.env.AUTH_RATE_LIMIT = '1000';
    app = await bootApp(testTransport());
    ada = await signUp(app, 'Ada');
  });

  afterAll(() => closeApp(app));

  const byEmail = (email: string) => dbOf(app).select().from(users).where(eq(users.email, email));
  const newUser = (email: string) => ({ email, name: 'Test', passwordHash: 'x' });

  test('what a request writes inside it is visible there, and gone afterwards', async () => {
    const body = { email: 'rollback@example.com', name: 'Rollback', password: 'correct horse 1' };

    await inRollback(app, async () => {
      await request(app).post('/auth/signup').send(body).expect(201);
      expect(await byEmail(body.email)).toHaveLength(1);
    });

    expect(await byEmail(body.email)).toHaveLength(0);
  });

  test('a failing test still rolls back, and its error comes through', async () => {
    const email = 'failing@example.com';
    const run = inRollback(app, async () => {
      await dbOf(app).insert(users).values(newUser(email));
      throw new Error('assertion failed');
    });

    await expect(run).rejects.toThrow('assertion failed');
    expect(await byEmail(email)).toHaveLength(0);
  });

  test('a test that never finishes is rolled back at its timeout', async () => {
    const email = 'stuck@example.com';
    const run = inRollback(
      app,
      async () => {
        await dbOf(app).insert(users).values(newUser(email));
        await new Promise(() => {}); // never settles
      },
      { timeout: 300 },
    );

    await expect(run).rejects.toThrow('Test ran past 300 ms');
    expect(await byEmail(email)).toHaveLength(0);
  });

  test('a test stuck on a lock fails at the lock timeout and lets go of its own', async () => {
    const db = dbOf(app);
    const host = app.get(getTransactionHostToken<Db>());
    const email = 'locked@example.com';
    let releaseLock!: () => void;
    let locked!: () => void;
    const lockTaken = new Promise<void>((resolve) => (locked = resolve));

    // Another connection takes Ada's row lock and keeps it until released.
    const holder = host.withoutTransaction(() =>
      db.transaction(async (tx) => {
        await tx.select().from(users).where(eq(users.id, ada.id)).for('update');
        locked();
        await new Promise<void>((resolve) => (releaseLock = resolve));
      }),
    );

    await lockTaken;

    const run = inRollback(app, async () => {
      await db.insert(users).values(newUser(email));
      await db.select().from(users).where(eq(users.id, ada.id)).for('update');
    });

    expect(await run.catch((error: Error) => String(error.cause))).toContain('lock timeout');
    releaseLock();
    await holder;
    expect(await byEmail(email)).toHaveLength(0);
  });
});
