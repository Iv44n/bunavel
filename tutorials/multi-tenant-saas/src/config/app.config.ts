type Env = Record<string, string | undefined>;

/** A value from `env`. The development default is used only outside production. */
function fromEnv(env: Env, name: string, devDefault: string): string {
  const value = env[name];

  if (value) return value;

  if (env.NODE_ENV === 'production') throw new Error(`${name} must be set in production`);

  return devDefault;
}

/** The Postgres URL: the only setting the migration script needs. */
export const databaseUrl = (env: Env = process.env) =>
  fromEnv(env, 'DATABASE_URL', 'postgres://bunavel:bunavel@localhost:5432/bunavel');

/**
 * The app's settings, read when the app boots (Bun loads `.env` for you). `env` is read at run
 * time, so the production checks apply even to a bundle built without NODE_ENV=production.
 */
export const appConfig = (env: Env = process.env) => ({
  databaseUrl: databaseUrl(env),
  // The web app's URL: invitation emails link to it.
  appUrl: fromEnv(env, 'APP_URL', 'http://localhost:5173'),
  mailFrom: env.MAIL_FROM ?? 'Acme <team@acme.dev>',
  // Without a key, emails are printed to the console; that is refused in production.
  resendApiKey: fromEnv(env, 'RESEND_API_KEY', ''),
});

export type AppConfig = ReturnType<typeof appConfig>;
