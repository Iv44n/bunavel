import { Test, request, type TestingModule } from 'bunavel/testing';
import { AppModule } from '../../src/app.module';
import { setupApp } from '../../src/app.setup';
import { createDatabase, dropDatabase, restoreEnv } from './database';

export const PG_URL = process.env.TEST_PG_URL;
export const STAFF = { email: 'staff@example.com', password: 'staff-password-123' };

const ENV = ['DATABASE_URL', 'STAFF_EMAIL', 'STAFF_PASSWORD', 'AUTH_RATE_LIMIT'] as const;

export interface TestApp {
  app: TestingModule;
  close(): Promise<void>;
}

/**
 * The real app on a database of its own, `example_ecommerce_<name>_<pid>`: each test file
 * passes its own name, and the process id keeps two runs at once apart.
 */
export async function startApp(
  name: string,
  env: { AUTH_RATE_LIMIT?: string } = {},
): Promise<TestApp> {
  const dbName = `example_ecommerce_${name}_${process.pid}`;
  const saved = ENV.map((key) => [key, process.env[key]] as const);

  process.env.DATABASE_URL = await createDatabase(PG_URL!, dbName);
  process.env.STAFF_EMAIL = STAFF.email;
  process.env.STAFF_PASSWORD = STAFF.password;
  // app.handle() requests have no client IP, so they all share one rate-limit count.
  process.env.AUTH_RATE_LIMIT = env.AUTH_RATE_LIMIT ?? '10000';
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
