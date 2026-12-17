import { afterAll, afterEach, beforeAll, beforeEach, setDefaultTimeout } from 'bun:test';
import { SQL } from 'bun';
import { getDrizzleToken, transactionAware } from 'bunavel/drizzle';
import { SchedulerRegistry } from 'bunavel/schedule';
import { Test, request, type TestingModule } from 'bunavel/testing';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/bun-sql';
import { signWebhook } from 'bunavel/webhooks/testing';
import { AppModule } from '../../src/app.module';
import { setupApp } from '../../src/app.setup';
import { relations, type Db } from '../../src/database/db';
import { DEV_WEBHOOK_SECRET } from '../../src/payments/payments.config';
import { releaseTestDatabase, restoreEnv, testDatabaseUrl } from './database';
import { TestTransaction } from './test-transaction';

export { PG_URL } from './database';

// Every request that signs up or in hashes a password (argon2id): slow on a busy machine.
setDefaultTimeout(30_000);

export const STAFF = { email: 'staff@example.com', password: 'staff-password-123' };

const ENV = [
  'DATABASE_URL',
  'STAFF_EMAIL',
  'STAFF_PASSWORD',
  'AUTH_RATE_LIMIT',
  'PAYMENTS_WEBHOOK_SECRET',
] as const;

/** The fake provider's signing secret in the tests. */
export const WEBHOOK_SECRET = DEV_WEBHOOK_SECRET;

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
    process.env.PAYMENTS_WEBHOOK_SECRET = WEBHOOK_SECRET;

    const builder = Test.createTestingModule(AppModule);

    if (rollback) {
      pool = new SQL(process.env.DATABASE_URL);
      tx = new TestTransaction(pool);
      // The database the app injects, on the test's transaction. transactionAware() lets
      // @Transactional() and the injected database follow it, as they do the real one.
      builder
        .overrideProvider(getDrizzleToken())
        .useValue(transactionAware(drizzle({ client: tx.client, relations })));
    }

    app = setupApp(await builder.compile()) as TestingModule;
    await app.init();
    // The tests run the expiry themselves; the every-minute job would race them.
    app.get(SchedulerRegistry).get('order-expiry').stop();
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
  await db.execute(sql`
    truncate users, sessions, products, cart_items, orders, order_items, payments,
      payment_events, bunavel_outbox_inbox`);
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

export interface PaymentBody {
  orderId: number;
  providerPaymentId: string;
  amountCents: number;
  currency: string;
  status: string;
  checkoutUrl: string;
}

/** Signs a payment event the way the provider does and posts it to the webhook route. */
export function sendPaymentEvent(
  app: TestingModule,
  type: string,
  data: { paymentId: string; amount: number; currency: string },
  options: { id?: string; timestamp?: Date; secret?: string } = {},
) {
  const { headers, body } = signWebhook({
    scheme: 'standard',
    secret: options.secret ?? WEBHOOK_SECRET,
    payload: { type, data },
    id: options.id,
    timestamp: options.timestamp,
  });

  return request(app).post('/webhooks/payments').set(headers).send(body);
}

/** Starts the order's payment and confirms it with a signed payment.succeeded webhook. */
export async function payOrder(app: TestingModule, auth: string, orderId: number) {
  const payment = await request(app)
    .post(`/orders/${orderId}/payment`)
    .set('authorization', auth)
    .expect(200)
    .json<PaymentBody>();

  await sendPaymentEvent(app, 'payment.succeeded', {
    paymentId: payment.providerPaymentId,
    amount: payment.amountCents,
    currency: payment.currency,
  }).expect(204);

  return payment;
}
