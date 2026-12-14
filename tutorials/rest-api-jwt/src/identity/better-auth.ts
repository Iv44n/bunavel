import { betterAuth } from 'better-auth';
import { jwt } from 'better-auth/plugins';
import { bunPassword } from 'bunavel/auth/better-auth';
import type { Pool } from 'pg';
import type { AppConfig } from '../config/app.config';

const DAY = 24 * 60 * 60;

/**
 * Better Auth owns users and password hashes, and its jwt plugin signs the access tokens with
 * a key pair it keeps (encrypted with the secret) in the database. Refresh tokens are the app's.
 */
export function createBetterAuth(config: AppConfig, pool: Pool) {
  return betterAuth({
    database: pool,
    baseURL: config.BETTER_AUTH_URL,
    secret: config.BETTER_AUTH_SECRET,
    logger: { disabled: config.NODE_ENV === 'test' },
    emailAndPassword: { enabled: true, password: bunPassword() },
    plugins: [
      jwt({
        jwt: { expirationTime: `${config.ACCESS_TOKEN_TTL}s` },
        // A new signing key every 30 days; the old one keeps verifying for another 30.
        jwks: { rotationInterval: 30 * DAY, gracePeriod: 30 * DAY },
      }),
    ],
  });
}

export type BetterAuth = ReturnType<typeof createBetterAuth>;
