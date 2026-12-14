import { SQL } from 'bun';
import { Test, request, type TestingModule, type TestingModuleBuilder } from 'bunavel/testing';
import { AppModule } from '../src/app.module';

export const PG_URL = process.env.TEST_PG_URL;

export type GqlResult<T = Record<string, unknown>> = {
  data?: T | null;
  errors?: Array<{ message: string; path?: string[]; extensions?: Record<string, unknown> }>;
};

/**
 * Boots the app on a database of its own on the TEST_PG_URL server, named after the example,
 * the test file and the process id, so parallel runs never share one. Sign-ups are limited
 * per IP, and every test request shares one, so the limit is raised unless `env` sets it.
 * `configure` can override providers before the app compiles.
 */
export async function bootApp(
  suffix: string,
  env: Record<string, string> = {},
  configure: (builder: TestingModuleBuilder) => TestingModuleBuilder = (builder) => builder,
) {
  const name = `example_graphql_api_${suffix}_${process.pid}`;
  const admin = new SQL(PG_URL!);

  try {
    await admin.unsafe(`drop database if exists ${name} with (force)`);
    await admin.unsafe(`create database ${name}`);
  } finally {
    await admin.close();
  }

  const url = new URL(PG_URL!);

  url.pathname = `/${name}`;

  const vars = { AUTH_RATE_LIMIT: '1000', ...env, DATABASE_URL: url.href };
  const saved = Object.fromEntries(Object.keys(vars).map((key) => [key, process.env[key]]));

  Object.assign(process.env, vars);

  const app = await configure(Test.createTestingModule(AppModule)).compile();

  await app.init();

  return {
    app,
    async close() {
      await app.close();

      const cleanup = new SQL(PG_URL!);

      try {
        await cleanup.unsafe(`drop database if exists ${name} with (force)`);
      } finally {
        await cleanup.close();
      }

      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    },
  };
}

/** Posts an operation, optionally as a signed-in user. */
export function gql<T = Record<string, unknown>>(
  app: TestingModule,
  query: string,
  variables?: Record<string, unknown>,
  token?: string,
): Promise<GqlResult<T>> {
  const req = request(app).post('/graphql');

  if (token) req.set('authorization', `Bearer ${token}`);

  return req.send({ query, variables }).expect(200).json<GqlResult<T>>();
}

/** Signs a new user up and returns their token and id. */
export async function signUp(app: TestingModule, name: string) {
  const res = await gql<{ signUp: { token: string; user: { id: string } } }>(
    app,
    'mutation ($input: SignUpInput!) { signUp(input: $input) { token user { id } } }',
    { input: { email: `${name}@example.com`, name, password: 'correct horse battery' } },
  );

  return { token: res.data!.signUp.token, id: res.data!.signUp.user.id };
}
