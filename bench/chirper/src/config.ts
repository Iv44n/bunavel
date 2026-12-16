import { clusterShare } from 'bunavel';
import type { SqlOptions } from 'bunavel/sql';

export interface AppConfig {
  env: string;
  debug: boolean;
  url: string;
  port: number;
  /** Requests must be for APP_URL's host; off in `local` and `testing`. */
  trustHosts: boolean;
  database: SqlOptions;
}

/** Pool size when DB_MAX_CONNECTIONS is unset. */
export const DEFAULT_MAX_CONNECTIONS = 10;

export function positiveInt(name: string, raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw === '') return fallback;

  const value = Number(raw);

  if (!Number.isInteger(value) || value < 1) throw new Error(`${name} must be an integer >= 1`);

  return value;
}

/**
 * This process's pool size. DB_MAX_CONNECTIONS is the budget of the whole app: with
 * WEB_CONCURRENCY=N the N processes split it, so together they open no more connections than one
 * process would.
 */
export function maxConnections(env: NodeJS.ProcessEnv = process.env): number {
  return clusterShare(
    positiveInt('DB_MAX_CONNECTIONS', env.DB_MAX_CONNECTIONS, DEFAULT_MAX_CONNECTIONS),
  );
}

/**
 * The database connection: DATABASE_URL when set, else the DB_* variables. MySQL 8 accounts use
 * caching_sha2_password, which over plain TCP needs the server's RSA key; the benchmark talks to
 * its database on a private network without TLS, as the other ports do.
 */
function database(env: NodeJS.ProcessEnv): SqlOptions {
  const max = maxConnections(env);
  const common = { max, allowPublicKeyRetrieval: true } as const;

  if (env.DATABASE_URL) return { url: env.DATABASE_URL, ...common };

  return {
    adapter: 'mysql',
    hostname: env.DB_HOST ?? '127.0.0.1',
    port: positiveInt('DB_PORT', env.DB_PORT, 3306),
    database: env.DB_DATABASE ?? 'chirper',
    username: env.DB_USERNAME ?? 'root',
    password: env.DB_PASSWORD ?? '',
    ...common,
  };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const appEnv = env.APP_ENV ?? 'production';
  const port = positiveInt('PORT', env.PORT, 8000);

  return {
    env: appEnv,
    debug: env.APP_DEBUG === 'true',
    url: env.APP_URL ?? `http://localhost:${port}`,
    port,
    trustHosts: appEnv !== 'local' && appEnv !== 'testing',
    database: database(env),
  };
}
