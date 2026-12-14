import { defineConfig } from 'bunavel/config';
import { z } from 'zod';

const EnvSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
    PORT: z.coerce.number().int().default(3000),
    DATABASE_URL: z.url().default('postgres://bunavel:bunavel@localhost:5432/bunavel'),
    // Encrypts the JWT signing keys at rest: a long random value, never a shared placeholder.
    BETTER_AUTH_SECRET: z.string().min(32),
    // The API's public URL: the issuer and audience of its access tokens.
    BETTER_AUTH_URL: z.url().optional(),
    // Seconds. Access tokens live 15 minutes; a refresh token unused for 7 days expires; a
    // sign-in lasts 30 days at most, however often it is refreshed.
    ACCESS_TOKEN_TTL: z.coerce.number().int().positive().default(900),
    REFRESH_TOKEN_TTL: z.coerce.number().int().positive().default(604_800),
    SESSION_MAX_AGE: z.coerce.number().int().positive().default(2_592_000),
    // Requests a client IP may make per minute to each route that checks credentials, and
    // (looser) to refresh and sign-out, which legitimate clients call more often.
    AUTH_RATE_LIMIT: z.coerce.number().int().positive().default(10),
    TOKEN_RATE_LIMIT: z.coerce.number().int().positive().default(60),
    // How many proxies sit in front of the app, so the rate limits see the client's IP in
    // X-Forwarded-For. Leave 0 when clients reach the app directly.
    TRUST_PROXY: z.coerce.number().int().min(0).default(0),
    // The OAuth client id from Google Cloud: ID tokens must be issued for it (their `aud`).
    GOOGLE_CLIENT_ID: z.string().min(1),
    // Only needed for the redirect flow; ID token sign-in doesn't use it.
    GOOGLE_CLIENT_SECRET: z.string().default(''),
    // Where Google publishes the keys that sign ID tokens. Tests point it at a local server.
    GOOGLE_JWKS_URL: z.url().default('https://www.googleapis.com/oauth2/v3/certs'),
    // Connecting or disconnecting a sign-in method needs a sign-in this recent (seconds).
    RECENT_AUTH_MAX_AGE: z.coerce.number().int().positive().default(300),
  })
  .refine((env) => env.NODE_ENV !== 'production' || env.BETTER_AUTH_URL !== undefined, {
    message: 'Required in production',
    path: ['BETTER_AUTH_URL'],
  })
  .transform((env) => ({
    ...env,
    BETTER_AUTH_URL: env.BETTER_AUTH_URL ?? 'http://localhost:3000',
  }));

/** The environment, validated at boot. A missing or invalid variable stops the app. */
export class AppConfig extends defineConfig(EnvSchema) {}
