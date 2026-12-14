import { SQL } from 'bun';
import { Bunavel, type Application } from 'bunavel';
import { request } from 'bunavel/testing';
import { AppModule, configureApp } from '../../src/app.module';
import { MigrationsService } from '../../src/database/migrations.service';
import type { TokenPair } from '../../src/identity/dto/tokens.dto';
import { CLIENT_ID, startFakeGoogle, type FakeGoogle } from './fake-google';

/** Postgres for the e2e tests; they skip when it isn't set. */
export const PG_URL = process.env.TEST_PG_URL;

export interface TestApp {
  app: Application;
  /** The test's own database, for checks the API doesn't expose. */
  db: SQL;
  /** Stands in for Google: signs ID tokens, serves its keys. */
  google: FakeGoogle;
  close: () => Promise<void>;
}

/**
 * Boots the app on a database of its own (created here, dropped by `close()`), migrated, with
 * the same global setup as main.ts, and Google replaced by a local fake. `request(app)` sends every request from the same (absent)
 * client address, so the auth rate limits are raised unless a test passes its own.
 */
export async function bootApp(env: Record<string, string> = {}): Promise<TestApp> {
  const admin = new SQL(PG_URL!);
  const name = `tutorial_google_login_${Bun.randomUUIDv7().replaceAll('-', '').slice(-10)}`;
  const url = new URL(PG_URL!);
  const google = await startFakeGoogle();

  await admin.unsafe(`create database ${name}`);
  url.pathname = `/${name}`;

  const restoreEnv = setEnv({
    DATABASE_URL: url.toString(),
    BETTER_AUTH_SECRET: 'test-secret-test-secret-test-secret-42',
    AUTH_RATE_LIMIT: '1000',
    TOKEN_RATE_LIMIT: '1000',
    GOOGLE_CLIENT_ID: CLIENT_ID,
    GOOGLE_JWKS_URL: google.jwksUrl,
    ...env,
  });
  const app = configureApp(await Bunavel.create(AppModule));
  const db = new SQL(url.toString());

  await app.get(MigrationsService).run();
  await app.init();

  return {
    app,
    db,
    google,
    close: async () => {
      await app.close();
      await google.stop();
      await db.close();
      await admin.unsafe(`drop database if exists ${name} with (force)`);
      await admin.close();
      restoreEnv();
    },
  };
}

/** Signs up a fresh user and returns their tokens. */
export async function signUp(app: Application, email: string, name = 'Ada'): Promise<TokenPair> {
  return request(app)
    .post('/auth/sign-up')
    .send({ email, name, password: 'correct horse battery' })
    .expect(201)
    .json<TokenPair>();
}

export const bearer = (tokens: TokenPair) => ({ authorization: `Bearer ${tokens.accessToken}` });

/** Sets environment variables and returns a function that puts the previous values back. */
function setEnv(values: Record<string, string>): () => void {
  const saved = Object.keys(values).map((key) => [key, process.env[key]] as const);

  Object.assign(process.env, values);

  return () => {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
}
