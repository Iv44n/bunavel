/** The Postgres URL: DATABASE_URL, required in production, else a local default. */
export function databaseUrl(env: Record<string, string | undefined> = process.env): string {
  if (env.DATABASE_URL) return env.DATABASE_URL;

  if (env.NODE_ENV === 'production') throw new Error('DATABASE_URL must be set in production');

  return 'postgres://bunavel:bunavel@localhost:5432/bunavel';
}
