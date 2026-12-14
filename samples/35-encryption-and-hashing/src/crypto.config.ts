import { deriveKey, keysFromEnv, type EncryptionOptions } from 'bunavel/auth';

// Development values only, refused in production. Generate real keys with:
//   bun -e "console.log(require('bunavel/auth').generateKey())"
const DEV_KEYS = '2026:k5/LbzCRUIyvQ8Ta4faDQPUlFooCsxiXQNB9mYvJQ38=';
const DEV_INDEX_SECRET = 'dev-only-index-secret-change-me-0123456789';

type Env = Record<string, string | undefined>;

function fromEnv(env: Env, name: string, devDefault: string): string {
  const value = env[name];

  if (value) return value;

  if (env.NODE_ENV === 'production') throw new Error(`${name} must be set in production`);

  return devDefault;
}

/**
 * The keyring (`APP_KEYS=id:key,id:key`, current first) and a separate key for blind indexes,
 * derived from `INDEX_SECRET`, so rotating the encryption keys leaves every index valid.
 */
export function encryptionOptions(env: Env = process.env) {
  return {
    keys: keysFromEnv(fromEnv(env, 'APP_KEYS', DEV_KEYS), 'APP_KEYS'),
    hashKey: deriveKey(fromEnv(env, 'INDEX_SECRET', DEV_INDEX_SECRET), { info: 'blind-index' }),
  } satisfies EncryptionOptions;
}
