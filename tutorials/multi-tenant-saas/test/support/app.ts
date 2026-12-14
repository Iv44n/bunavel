import { getDrizzleToken } from 'bunavel/drizzle';
import { MAIL_OPTIONS, type TestTransport } from 'bunavel/mail';
import { Test, request, type TestingModule, type TestingModuleBuilder } from 'bunavel/testing';
import { AppModule, configureApp } from '../../src/app.module';
import type { Db } from '../../src/database/db';
import { PG_URL, createTestDatabase, type TestDatabase } from './database';

export { PG_URL, inRollback } from './database';

if (!PG_URL) console.warn('Skipping the multi-tenant-saas e2e tests: TEST_PG_URL is not set');

/** The environment variables a suite changes, put back exactly when it closes the app. */
const SAVED = ['DATABASE_URL', 'AUTH_RATE_LIMIT'].map((name) => [name, process.env[name]] as const);

// Each app's own database, dropped when the app closes.
const databases = new WeakMap<TestingModule, TestDatabase>();

function restoreEnv(): void {
  for (const [name, value] of SAVED) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
}

/** The app's injected database: inside `inRollback()` it is the test's transaction. */
export const dbOf = (app: TestingModule) => app.get(getDrizzleToken<Db>());

/**
 * The app as main.ts builds it, on a migrated database of its own (see createTestDatabase()),
 * with emails kept in `outbox`. `override` can replace more providers. Tests run from any
 * folder: nothing depends on a preload or the working directory.
 */
export async function bootApp(
  outbox: TestTransport,
  override: (builder: TestingModuleBuilder) => TestingModuleBuilder = (builder) => builder,
): Promise<TestingModule> {
  const database = await createTestDatabase();

  process.env.DATABASE_URL = database.url;

  const builder = Test.createTestingModule(AppModule)
    .overrideProvider(MAIL_OPTIONS)
    .useValue({ from: 'Acme <team@acme.dev>', transport: outbox });
  const app = await override(builder).compile();

  databases.set(app, database);
  configureApp(app);
  await app.init();

  return app;
}

/**
 * A file's afterAll: closes the app and drops its database, with everything the file's
 * `beforeAll` and committed tests wrote, then puts the env back.
 */
export async function closeApp(app: TestingModule | undefined): Promise<void> {
  if (app) {
    await app.close();
    await databases.get(app)?.drop();
  }

  restoreEnv();
}

export interface Session {
  id: string;
  email: string;
  auth: { authorization: string };
}

/** Signs a user up and returns their id and an Authorization header. */
export async function signUp(app: TestingModule, name: string): Promise<Session> {
  const email = `${name.toLowerCase()}@example.com`;
  const { user, token } = await request(app)
    .post('/auth/signup')
    .send({ email, name, password: 'correct horse battery' })
    .expect(201)
    .json<{ user: { id: string }; token: string }>();

  return { id: user.id, email, auth: { authorization: `Bearer ${token}` } };
}

/** Creates an organization owned by `owner` and returns its id. */
export async function createOrg(app: TestingModule, owner: Session, name: string) {
  const org = await request(app)
    .post('/orgs')
    .set(owner.auth)
    .send({ name })
    .expect(201)
    .json<{ id: string }>();

  return org.id;
}

/** The invitation token from the last email sent to `email`. */
export function tokenFrom(outbox: TestTransport, email: string): string {
  const mail = outbox.to(email).at(-1);
  const token = mail?.text?.match(/token=([\w.-]+)/)?.[1];

  if (!token) throw new Error(`No invitation email for ${email}`);

  return token;
}

/** Invites `user` into the organization as `role` and accepts, the way a real user would. */
export async function addMember(
  app: TestingModule,
  outbox: TestTransport,
  orgId: string,
  inviter: Session,
  user: Session,
  role: 'admin' | 'member',
): Promise<void> {
  await request(app)
    .post(`/orgs/${orgId}/invitations`)
    .set(inviter.auth)
    .send({ email: user.email, role })
    .expect(201);
  await request(app)
    .post('/invitations/accept')
    .set(user.auth)
    .send({ token: tokenFrom(outbox, user.email) })
    .expect(200);
}
