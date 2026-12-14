import { afterAll, afterEach, beforeAll, beforeEach, setDefaultTimeout } from 'bun:test';
import { SQL } from 'bun';
import { getDrizzleToken, transactionAware } from 'bunavel/drizzle';
import { Test, request, type TestingModule } from 'bunavel/testing';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/bun-sql';
import { AppModule } from '../../src/app.module';
import { setupApp } from '../../src/app.setup';
import { dbSchema, type Db } from '../../src/database/db';
import { releaseTestDatabase, restoreEnv, testDatabaseUrl } from './database';
import { TestTransaction } from './test-transaction';

export { PG_URL } from './database';

// Every request that signs up or in hashes a password (argon2id): slow on a busy machine.
setDefaultTimeout(30_000);

export const STAFF = { email: 'staff@example.com', password: 'staff-password-123' };

const ENV = ['DATABASE_URL', 'STAFF_EMAIL', 'STAFF_PASSWORD', 'AUTH_RATE_LIMIT'] as const;

export interface TestAppOptions {
  /**
   * true (the default): each test runs in a transaction that rolls back when it ends. false:
   * writes commit, for tests that race requests against each other; the tables are emptied
   * when the file ends.
   */
  rollback?: boolean;
  env?: { AUTH_RATE_LIMIT?: string };
}

export interface TestApp {
  readonly app: TestingModule;
  /** The app's database: inside a rolled-back test, its transaction. */
  readonly db: Db;
}

/**
 * The real app on the test database, for the test file that calls it: built before the
 * file's tests and closed after them.
 */
export function testApp(options: TestAppOptions = {}): TestApp {
  const rollback = options.rollback ?? true;
  const saved = ENV.map((key) => [key, process.env[key]] as const);
  let app: TestingModule | undefined;
  let pool: SQL | undefined;
  let tx: TestTransaction | undefined;

  beforeAll(async () => {
    process.env.DATABASE_URL = await testDatabaseUrl();
    process.env.STAFF_EMAIL = STAFF.email;
    process.env.STAFF_PASSWORD = STAFF.password;
    // app.handle() requests have no client IP, so they all share one rate-limit count.
    process.env.AUTH_RATE_LIMIT = options.env?.AUTH_RATE_LIMIT ?? '10000';

    const builder = Test.createTestingModule(AppModule);

    if (rollback) {
      pool = new SQL(process.env.DATABASE_URL);
      tx = new TestTransaction(pool);
      // The database the app injects, on the test's transaction. transactionAware() lets
      // @Transactional() and the injected database follow it, as they do the real one.
      builder
        .overrideProvider(getDrizzleToken())
        .useValue(transactionAware(drizzle({ client: tx.client, schema: dbSchema })));
    }

    app = setupApp(await builder.compile()) as TestingModule;
    await app.init();
  });

  if (rollback) {
    beforeEach(() => tx!.begin());
    afterEach(() => tx!.rollback());
  }

  afterAll(async () => {
    if (app && !rollback) await emptyTables(app.get(getDrizzleToken<Db>()));

    await app?.close();
    await pool?.close();
    await releaseTestDatabase();

    for (const [key, value] of saved) restoreEnv(key, value);
  });

  return {
    get app() {
      return app!;
    },
    get db() {
      return app!.get(getDrizzleToken<Db>());
    },
  };
}

/** Deletes what a file of committed tests wrote, so the next file starts empty. */
async function emptyTables(db: Db): Promise<void> {
  await db.execute(sql`truncate users, sessions, products, cart_items, orders, order_items`);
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

export interface ProductBody {
  id: number;
  sku: string;
  name: string;
  priceCents: number;
  stock: number;
  active: boolean;
}

let skus = 0;

export async function newProduct(
  app: TestingModule,
  staff: string,
  fields: { priceCents: number; stock: number; name?: string },
): Promise<ProductBody> {
  return request(app)
    .post('/products')
    .set('authorization', staff)
    .send({ sku: `SKU-${++skus}`, name: fields.name ?? `Product ${skus}`, ...fields })
    .expect(201)
    .json<ProductBody>();
}

export const ADDRESS = {
  name: 'Ada Lovelace',
  line1: '12 St James Square',
  city: 'London',
  postalCode: 'SW1Y 4JH',
  country: 'GB',
};
