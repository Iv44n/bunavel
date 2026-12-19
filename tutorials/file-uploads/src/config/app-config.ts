import type { S3Options } from 'bun';

/** Everything the app reads from the environment, parsed once at startup. */
export interface AppConfig {
  /** The base URL links point at, e.g. `https://files.example.com`. */
  publicUrl: string;
  /** Signs API tokens and download links. */
  secret: string;
  /** The SQLite file that holds file records (`:memory:` in tests). */
  databasePath: string;
  /** Where file bytes go: a directory on this machine, or an S3 bucket. */
  storage: { driver: 'local'; root: string } | { driver: 's3'; s3: S3Options };
  /** Prepended to every storage key, so several apps can share a bucket. */
  keyPrefix: string;
  /** How many bytes each user may store in total. */
  quotaBytes: number;
  /** Requests each client may make per route and minute. */
  rateLimit: number;
  /** How many proxies sit in front of the app (their X-Forwarded-For is trusted); 0 for none. */
  trustProxy: number;
}

type Env = Record<string, string | undefined>;

/** A value from the environment; the development default is refused in production. */
function required(env: Env, name: string, devDefault: string): string {
  const value = env[name];

  if (value) return value;

  if (env.NODE_ENV === 'production') throw new Error(`${name} must be set in production`);

  return devDefault;
}

function wholeNumber(env: Env, name: string, fallback: number, min = 1): number {
  const value = Number(env[name] ?? fallback);

  if (!Number.isSafeInteger(value) || value < min)
    throw new Error(`${name} must be a whole number of at least ${min}`);

  return value;
}

export function loadConfig(env: Env = process.env): AppConfig {
  const port = env.PORT ?? '3000';
  const driver = env.STORAGE_DRIVER ?? 'local';

  if (driver !== 'local' && driver !== 's3')
    throw new Error(`STORAGE_DRIVER must be "local" or "s3", not "${driver}"`);

  const secret = required(env, 'APP_SECRET', 'dev-only-secret-dev-only-secret-dev-only');

  if (secret.length < 32) throw new Error('APP_SECRET must be at least 32 characters');

  const quotaBytes = wholeNumber(env, 'QUOTA_BYTES', 10 * 1024 * 1024);
  const rateLimit = wholeNumber(env, 'RATE_LIMIT', 120);
  const trustProxy = wholeNumber(env, 'TRUST_PROXY', 0, 0);

  return {
    // Without a trailing slash, so `${publicUrl}/links` has no empty segment.
    publicUrl: required(env, 'PUBLIC_URL', `http://localhost:${port}`).replace(/\/+$/, ''),
    secret,
    databasePath: env.DATABASE_PATH ?? 'data/files.sqlite',
    storage:
      driver === 'local'
        ? { driver, root: env.STORAGE_DIR ?? 'data/files' }
        : {
            driver,
            // Bun's own S3 variable names.
            s3: {
              bucket: required(env, 'S3_BUCKET', 'uploads'),
              endpoint: env.S3_ENDPOINT,
              region: env.S3_REGION ?? 'us-east-1',
              accessKeyId: env.S3_ACCESS_KEY_ID,
              secretAccessKey: env.S3_SECRET_ACCESS_KEY,
            },
          },
    keyPrefix: env.STORAGE_PREFIX ?? '',
    quotaBytes,
    rateLimit,
    trustProxy,
  };
}
