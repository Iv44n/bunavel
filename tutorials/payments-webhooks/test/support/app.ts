import { Test, request, type TestingModule } from 'bunavel/testing';
import { signWebhook } from 'bunavel/webhooks/testing';
import { AppModule } from '../../src/app.module';
import { setupApp } from '../../src/app.setup';
import { DEV_WEBHOOK_SECRET } from '../../src/payments/payments.config';
import { createDatabase, dropDatabase, restoreEnv } from './database';

export const PG_URL = process.env.TEST_PG_URL;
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

export interface TestApp {
  app: TestingModule;
  close(): Promise<void>;
}

/**
 * The real app on a database of its own, `example_payments_<name>_<pid>`: each test file
 * passes its own name, and the process id keeps two runs at once apart.
 */
export async function startApp(
  name: string,
  env: { AUTH_RATE_LIMIT?: string } = {},
): Promise<TestApp> {
  const dbName = `example_payments_${name}_${process.pid}`;
  const saved = ENV.map((key) => [key, process.env[key]] as const);

  process.env.DATABASE_URL = await createDatabase(PG_URL!, dbName);
  process.env.STAFF_EMAIL = STAFF.email;
  process.env.STAFF_PASSWORD = STAFF.password;
  // app.handle() requests have no client IP, so they all share one rate-limit count.
  process.env.AUTH_RATE_LIMIT = env.AUTH_RATE_LIMIT ?? '10000';
  process.env.PAYMENTS_WEBHOOK_SECRET = WEBHOOK_SECRET;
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
