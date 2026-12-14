import { SQL } from 'bun';
import { MAIL_OPTIONS, type TestTransport } from 'bunavel/mail';
import { Test, request, type TestingModule, type TestingModuleBuilder } from 'bunavel/testing';
import { AppModule, configureApp } from '../src/app.module';

export const PG_URL = process.env.TEST_PG_URL;

if (!PG_URL) console.warn('Skipping the multi-tenant-saas e2e tests: TEST_PG_URL is not set');

/** The environment variables a suite changes, put back exactly in afterAll. */
const SAVED = ['DATABASE_URL', 'AUTH_RATE_LIMIT'].map((name) => [name, process.env[name]] as const);

export function restoreEnv(): void {
  for (const [name, value] of SAVED) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
}

/** A throwaway database on the TEST_PG_URL server, e.g. example_saas_projects_<pid>. */
export async function createDatabase(suite: string): Promise<{ url: string; name: string }> {
  const name = `example_saas_${suite}_${process.pid}`;
  const admin = new SQL(PG_URL!);

  try {
    await admin.unsafe(`drop database if exists ${name} with (force)`);
    await admin.unsafe(`create database ${name}`);
  } finally {
    await admin.close();
  }

  const url = new URL(PG_URL!);

  url.pathname = `/${name}`;

  return { url: url.href, name };
}

export async function dropDatabase(name: string): Promise<void> {
  const admin = new SQL(PG_URL!);

  try {
    await admin.unsafe(`drop database if exists ${name} with (force)`);
  } finally {
    await admin.close();
  }
}

/**
 * The app as main.ts builds it, on `databaseUrl`, with emails kept in `outbox`. `override` can
 * replace more providers.
 */
export async function bootApp(
  databaseUrl: string,
  outbox: TestTransport,
  override: (builder: TestingModuleBuilder) => TestingModuleBuilder = (builder) => builder,
): Promise<TestingModule> {
  process.env.DATABASE_URL = databaseUrl;

  const builder = Test.createTestingModule(AppModule)
    .overrideProvider(MAIL_OPTIONS)
    .useValue({ from: 'Acme <team@acme.dev>', transport: outbox });
  const app = await override(builder).compile();

  configureApp(app);
  await app.init();

  return app;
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
