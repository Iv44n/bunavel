import { getDrizzleToken } from 'bunavel/drizzle';
import { Test, request, type TestingModule, type TestingModuleBuilder } from 'bunavel/testing';
import { eq, inArray, sql } from 'drizzle-orm';
import { AppModule } from '../../src/app.module';
import { setupApp } from '../../src/app.setup';
import { localDate } from '../../src/common/time';
import type { Db } from '../../src/database/db';
import { bookings, resources, users } from '../../src/database/schema';

import { createTestDatabase } from './database';

export { PG_URL, inRollback } from './database';
export const STAFF = { email: 'staff@example.com', password: 'staff-password-123' };

const ENV = [
  'DATABASE_URL',
  'STAFF_EMAIL',
  'STAFF_PASSWORD',
  'AUTH_RATE_LIMIT',
  'BOOKING_HORIZON_DAYS',
] as const;

export interface TestApp {
  app: TestingModule;
  /** The app's injected database: inside `inRollback()` it is the test's transaction. */
  db: Db;
  close(): Promise<void>;
}

/**
 * The real app on a migrated database of its own (see createTestDatabase()), dropped again by
 * `close()`. Tests run from any folder: nothing depends on a preload or the working directory.
 */
export async function startApp(
  env: { AUTH_RATE_LIMIT?: string } = {},
  configure: (builder: TestingModuleBuilder) => TestingModuleBuilder = (builder) => builder,
): Promise<TestApp> {
  const saved = ENV.map((key) => [key, process.env[key]] as const);
  const database = await createTestDatabase();

  process.env.DATABASE_URL = database.url;
  process.env.STAFF_EMAIL = STAFF.email;
  process.env.STAFF_PASSWORD = STAFF.password;
  // app.handle() requests have no client IP, so they all share one rate-limit count.
  process.env.AUTH_RATE_LIMIT = env.AUTH_RATE_LIMIT ?? '10000';
  // Far enough to reach next year's clock changes in the slot tests.
  process.env.BOOKING_HORIZON_DAYS = '400';
  const app = setupApp(
    await configure(Test.createTestingModule(AppModule)).compile(),
  ) as TestingModule;

  await app.init();

  return {
    app,
    db: app.get(getDrizzleToken<Db>()),
    async close() {
      await app.close();
      await database.drop();

      for (const [key, value] of saved) restoreEnv(key, value);
    },
  };
}

/**
 * Deletes what committed tests leave behind: every booking and resource, and every customer
 * (their sessions go with them). The staff account seeded at boot stays. A row a stuck request
 * still holds makes it fail after the lock timeout instead of hanging the hook.
 */
export async function deleteCommitted(db: Db): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.execute(sql`set local lock_timeout = '2s'`);
    await tx.delete(bookings);
    await tx.delete(resources);

    const customers = tx.select({ id: users.id }).from(users).where(eq(users.role, 'customer'));

    await tx.delete(users).where(inArray(users.id, customers));
  });
}

/** Puts back an environment variable a test changed, or removes it when it wasn't set. */
function restoreEnv(name: string, value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

export async function login(app: TestingModule, email: string, password: string) {
  const res = await request(app)
    .post('/auth/login')
    .send({ email, password })
    .expect(200)
    .json<{ token: string }>();

  return `Bearer ${res.token}`;
}

let customers = 0;

/** Registers a new customer and resolves their authorization header. */
export async function newCustomer(app: TestingModule): Promise<string> {
  const email = `customer${++customers}@example.com`;
  const password = 'customer-password-123';

  await request(app).post('/auth/register').send({ email, password }).expect(201);

  return login(app, email, password);
}

export interface ResourceBody {
  id: number;
  name: string;
  timeZone: string;
  opensAt: string;
  closesAt: string;
  slotMinutes: number;
  active: boolean;
}

export function newResource(
  app: TestingModule,
  staff: string,
  fields: Partial<Omit<ResourceBody, 'id' | 'active'>> = {},
): Promise<ResourceBody> {
  return request(app)
    .post('/resources')
    .set('authorization', staff)
    .send({
      name: 'Court 1',
      timeZone: 'Europe/Berlin',
      opensAt: '09:00',
      closesAt: '12:00',
      slotMinutes: 60,
      ...fields,
    })
    .expect(201)
    .json<ResourceBody>();
}

export interface SlotBody {
  startsAt: string;
  localStartsAt: string;
}

/** A new resource and its free slots on the day five days from now. */
export async function resourceWithSlots(
  app: TestingModule,
  staff: string,
  timeZone = 'Europe/Berlin',
) {
  const resource = await newResource(app, staff, { timeZone });
  const date = dateIn(5, timeZone);
  const { slots } = await request(app)
    .get(`/resources/${resource.id}/slots`)
    .query({ date })
    .json<{ slots: SlotBody[] }>();

  return { resource, date, slots };
}

export function book(app: TestingModule, auth: string, resourceId: number, startsAt: string) {
  return request(app).post('/bookings').set('authorization', auth).send({ resourceId, startsAt });
}

/** The calendar date `days` from now in `timeZone`, as `YYYY-MM-DD`. */
export function dateIn(days: number, timeZone: string): string {
  return localDate(new Date(Date.now() + days * 24 * 60 * 60 * 1000), timeZone);
}

/** The last Sunday of `month` (0-11) in `year`. */
function lastSunday(year: number, month: number): Date {
  const last = new Date(Date.UTC(year, month + 1, 0));

  last.setUTCDate(last.getUTCDate() - last.getUTCDay());

  return last;
}

/**
 * The next last Sunday of `month` that is at least two days away: this year's if it is still
 * ahead, else next year's. Always within the tests' 400-day booking horizon.
 */
function nextLastSunday(month: number): string {
  const soon = Date.now() + 2 * 24 * 60 * 60 * 1000;
  const year = new Date().getUTCFullYear();
  const day =
    lastSunday(year, month).getTime() > soon
      ? lastSunday(year, month)
      : lastSunday(year + 1, month);

  return day.toISOString().slice(0, 10);
}

/** The next day Europe's clocks go forward (last Sunday of March). */
export const nextSpringForward = () => nextLastSunday(2);

/** The next day Europe's clocks go back (last Sunday of October). */
export const nextFallBack = () => nextLastSunday(9);
