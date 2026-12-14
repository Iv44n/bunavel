import { getDrizzleToken } from 'bunavel/drizzle';
import { Test, request, type TestingModule, type TestingModuleBuilder } from 'bunavel/testing';
import { AppModule } from '../../src/app.module';
import type { Db } from '../../src/database/db';
import { createTestDatabase } from './database';

export { PG_URL, inRollback } from './database';

/**
 * Boots the app on a migrated database of its own (see createTestDatabase()), which `close()`
 * drops again, so what a file's `beforeAll` or a committed test wrote goes with it. Tests run
 * from any folder: nothing depends on a preload or the working directory.
 *
 * Sign-ups are limited per IP and every test request shares one, so the limit is raised unless
 * `env` sets it. `instances` boots more than one app on the same database, as a deployment
 * would run them, and `configure` can override providers before each compiles.
 */
export async function bootApp(
  env: Record<string, string> = {},
  instances = 1,
  configure: (builder: TestingModuleBuilder) => TestingModuleBuilder = (builder) => builder,
) {
  const database = await createTestDatabase();
  const vars = { AUTH_RATE_LIMIT: '1000', ...env, DATABASE_URL: database.url };
  const saved = Object.fromEntries(Object.keys(vars).map((key) => [key, process.env[key]]));

  Object.assign(process.env, vars);

  const apps: TestingModule[] = [];

  for (let i = 0; i < instances; i++) {
    const app = await configure(Test.createTestingModule(AppModule)).compile();

    await app.init();
    apps.push(app);
  }

  return {
    app: apps[0]!,
    apps,
    /** The app's injected database: inside `inRollback()` it is the test's transaction. */
    db: apps[0]!.get(getDrizzleToken<Db>()),
    async close() {
      for (const app of apps) await app.close();

      // `with (force)` ends any connection a stuck test left open, so this never waits.
      await database.drop();

      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    },
  };
}

export interface TestUser {
  token: string;
  user: { id: number; name: string; email: string };
}

/** Signs a new user up. */
export function signUp(app: TestingModule, name: string): Promise<TestUser> {
  return request(app)
    .post('/auth/signup')
    .send({ email: `${name}@example.com`, name, password: 'correct horse battery' })
    .expect(201)
    .json<TestUser>();
}

/** A request builder that sends the user's token. */
export function as(app: TestingModule, { token }: TestUser) {
  const auth = { authorization: `Bearer ${token}` };

  return {
    get: (path: string) => request(app).get(path).set(auth),
    post: (path: string) => request(app).post(path).set(auth),
    patch: (path: string) => request(app).patch(path).set(auth),
    delete: (path: string) => request(app).delete(path).set(auth),
  };
}

/** Creates a project owned by `owner` and returns its id. */
export async function createProject(app: TestingModule, owner: TestUser, name = 'Launch') {
  const project = await as(app, owner)
    .post('/projects')
    .send({ name })
    .expect(201)
    .json<{ id: number }>();

  return project.id;
}

/** The owner invites the user, and the user accepts. */
export async function addMember(
  app: TestingModule,
  projectId: number,
  owner: TestUser,
  member: TestUser,
) {
  await as(app, owner)
    .post(`/projects/${projectId}/invitations`)
    .send({ email: member.user.email })
    .expect(202);

  const invitations = await as(app, member).get('/invitations').json<Array<{ id: number }>>();

  for (const { id } of invitations) {
    await as(app, member).post(`/invitations/${id}/accept`).expect(200);
  }
}
