import { Test, request, type TestingModule } from 'bunavel/testing';
import { AppModule } from '../../src/app.module';
import { setupApp } from '../../src/app.setup';
import { localDate } from '../../src/common/time';
import { createDatabase, dropDatabase, restoreEnv } from './database';

export const PG_URL = process.env.TEST_PG_URL;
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
  close(): Promise<void>;
}

/**
 * The real app on a database of its own, `example_booking_<name>_<pid>`: each test file
 * passes its own name, and the process id keeps two runs at once apart.
 */
export async function startApp(
  name: string,
  env: { AUTH_RATE_LIMIT?: string } = {},
): Promise<TestApp> {
  const dbName = `example_booking_${name}_${process.pid}`;
  const saved = ENV.map((key) => [key, process.env[key]] as const);

  process.env.DATABASE_URL = await createDatabase(PG_URL!, dbName);
  process.env.STAFF_EMAIL = STAFF.email;
  process.env.STAFF_PASSWORD = STAFF.password;
  // app.handle() requests have no client IP, so they all share one rate-limit count.
  process.env.AUTH_RATE_LIMIT = env.AUTH_RATE_LIMIT ?? '10000';
  // Far enough to reach next year's clock changes in the slot tests.
  process.env.BOOKING_HORIZON_DAYS = '400';
  const app = setupApp(await Test.createTestingModule(AppModule).compile()) as TestingModule;

  await app.init();

  return {
    app,
    async close() {
      await app.close();
      await dropDatabase(PG_URL!, dbName);

      for (const [key, value] of saved) restoreEnv(key, value);
    },
  };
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
