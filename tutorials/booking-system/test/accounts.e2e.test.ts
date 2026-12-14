import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { request } from 'bunavel/testing';
import { count, lte, sql } from 'drizzle-orm';
import { sessions } from '../src/database/schema';
import { PG_URL, STAFF, inRollback, login, startApp, type TestApp } from './support/app';

describe.skipIf(!PG_URL)('accounts (TEST_PG_URL)', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await startApp();
  });

  afterAll(() => t?.close());

  test('registers a customer, signs in, reads /auth/me and signs out', () =>
    inRollback(t.app, async () => {
      const user = await request(t.app)
        .post('/auth/register')
        .send({ email: 'Ada@Example.com', password: 'correct-horse-battery' })
        .expect(201)
        .json<{ id: number; email: string; role: string }>();

      expect(user).toEqual({ id: user.id, email: 'ada@example.com', role: 'customer' });

      const auth = await login(t.app, 'ada@example.com', 'correct-horse-battery');

      await request(t.app).get('/auth/me').set('authorization', auth).expect(200, user);
      await request(t.app).post('/auth/logout').set('authorization', auth).expect(204);
      await request(t.app).get('/auth/me').set('authorization', auth).expect(401);
    }));

  test('ignores a role in the sign-up body: everyone signs up as a customer', () =>
    inRollback(t.app, async () => {
      const user = await request(t.app)
        .post('/auth/register')
        .send({ email: 'mallory@example.com', password: 'mallory-password-1', role: 'staff' })
        .expect(201)
        .json<{ role: string }>();

      expect(user.role).toBe('customer');
    }));

  test('refuses a taken email, a short password and a wrong password', () =>
    inRollback(t.app, async () => {
      const body = { email: 'bob@example.com', password: 'bob-password-123' };

      await request(t.app).post('/auth/register').send(body).expect(201);
      await request(t.app).post('/auth/register').send(body).expect(409);
      await request(t.app)
        .post('/auth/register')
        .send({ email: 'eve@example.com', password: 'short' })
        .expect(400);
      await request(t.app)
        .post('/auth/login')
        .send({ email: body.email, password: 'wrong-password' })
        .expect(401);
      await request(t.app)
        .post('/auth/login')
        .send({ email: 'nobody@example.com', password: 'wrong-password' })
        .expect(401);
    }));

  test('seeds the staff account from STAFF_EMAIL and STAFF_PASSWORD', () =>
    inRollback(t.app, async () => {
      const auth = await login(t.app, STAFF.email, STAFF.password);
      const me = await request(t.app).get('/auth/me').set('authorization', auth).json();

      expect(me).toMatchObject({ email: STAFF.email, role: 'staff' });
    }));

  test('an expired session is refused, and removed at the next sign-in', () =>
    inRollback(t.app, async () => {
      const auth = await login(t.app, STAFF.email, STAFF.password);

      await t.db.update(sessions).set({ expiresAt: sql`now() - interval '1 second'` });
      await request(t.app).get('/auth/me').set('authorization', auth).expect(401);
      await login(t.app, STAFF.email, STAFF.password);

      const [expired] = await t.db
        .select({ n: count() })
        .from(sessions)
        .where(lte(sessions.expiresAt, sql`now()`));

      expect(expired!.n).toBe(0);
    }));

  test('protected routes need a valid token', () =>
    inRollback(t.app, async () => {
      await request(t.app).get('/bookings').expect(401);
      await request(t.app)
        .get('/bookings')
        .set('authorization', 'Bearer not-a-real-token-at-all')
        .expect(401);
    }));
});

describe.skipIf(!PG_URL)('sign-in rate limit (TEST_PG_URL)', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await startApp({ AUTH_RATE_LIMIT: '3' });
  });

  afterAll(() => t?.close());

  test('a fourth sign-in attempt within a minute gets a 429', () =>
    inRollback(t.app, async () => {
      const guess = { email: STAFF.email, password: 'wrong-password' };

      for (let i = 0; i < 3; i++) await request(t.app).post('/auth/login').send(guess).expect(401);

      const res = await request(t.app).post('/auth/login').send(guess).expect(429);

      expect(Number(res.headers.get('retry-after'))).toBeGreaterThan(0);
      // The right password doesn't get through either until the window ends.
      await request(t.app).post('/auth/login').send(STAFF).expect(429);
    }));

  test('sign-up is limited too', () =>
    inRollback(t.app, async () => {
      const body = (n: number) => ({
        email: `flood${n}@example.com`,
        password: 'flood-password-1',
      });

      for (let i = 0; i < 3; i++)
        await request(t.app).post('/auth/register').send(body(i)).expect(201);

      await request(t.app).post('/auth/register').send(body(3)).expect(429);
    }));
});
