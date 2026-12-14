import { betterAuth } from 'better-auth';
import { jwt } from 'better-auth/plugins';
import { bunPassword } from 'bunavel/auth/better-auth';
import type { Pool } from 'pg';
import type { AppConfig } from '../config/app.config';
import type { GoogleIdTokenVerifier } from './google/google-id-token.verifier';

const DAY = 24 * 60 * 60;

/**
 * Better Auth owns users, password hashes and connected accounts, and its jwt plugin signs the
 * access tokens. Google sign-in takes an ID token the client got from Google.
 */
export function createBetterAuth(config: AppConfig, pool: Pool, google: GoogleIdTokenVerifier) {
  return betterAuth({
    database: pool,
    baseURL: config.BETTER_AUTH_URL,
    secret: config.BETTER_AUTH_SECRET,
    logger: { disabled: config.NODE_ENV === 'test' },
    emailAndPassword: { enabled: true, password: bunPassword() },
    socialProviders: {
      google: {
        clientId: config.GOOGLE_CLIENT_ID,
        clientSecret: config.GOOGLE_CLIENT_SECRET,
        // Our own check, against GOOGLE_JWKS_URL, so tests can use a local key set.
        verifyIdToken: async (token, nonce) => (await google.verify(token, nonce)) !== null,
      },
    },
    account: {
      // A Google sign-in never joins an existing account by email: the account's owner
      // connects Google while signed in (POST /me/accounts/google).
      accountLinking: { disableImplicitLinking: true },
    },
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
