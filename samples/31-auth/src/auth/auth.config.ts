/** A value from the environment; a development default is used only outside production. */
function fromEnv(name: string, devDefault: string): string {
  const value = process.env[name];

  if (value) return value;

  if (process.env.NODE_ENV === 'production') throw new Error(`${name} must be set in production`);

  return devDefault;
}

/** Better Auth settings from the environment. */
export const authConfig = () => ({
  database: process.env.AUTH_DATABASE ?? 'auth.sqlite',
  baseURL: fromEnv('BETTER_AUTH_URL', 'http://localhost:3000'),
  // Signs session cookies: a long random value, the same on every instance.
  secret: fromEnv('BETTER_AUTH_SECRET', 'dev-only-secret-change-me-dev-only-secret'),
});

export type AuthConfig = ReturnType<typeof authConfig>;
