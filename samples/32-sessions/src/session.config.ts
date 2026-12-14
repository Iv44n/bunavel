import type { SessionModuleOptions } from 'bunavel/session';
import { memoryStore, redisStore } from 'bunavel/session';
import { z } from 'zod';

/** What every session may hold, checked when it is saved and when it is loaded. */
export const SessionSchema = z.object({
  userId: z.string().optional(),
  cart: z.array(z.string()).optional(),
});

export type AppSession = z.infer<typeof SessionSchema>;

export interface SessionConfig {
  /** Keep sessions in Redis (shared by every instance); unset keeps them in this process. */
  redisUrl?: string;
  /** Signs the cookie: at least 32 characters. List several, newest first, to rotate. */
  secrets: string[];
}

export function sessionConfig(): SessionConfig {
  const secret = process.env.SESSION_SECRET;

  if (!secret && process.env.NODE_ENV === 'production')
    throw new Error('SESSION_SECRET must be set in production');

  return {
    redisUrl: process.env.REDIS_URL || undefined,
    secrets: [secret || 'dev-only-session-secret-change-me-0123456789'],
  };
}

export function sessionOptions(config: SessionConfig): SessionModuleOptions {
  return {
    secrets: config.secrets,
    // redisStore() uses RedisModule's connection, which the app closes on shutdown.
    store: config.redisUrl ? redisStore({ prefix: 'sample_32_sessions:' }) : memoryStore(),
    schema: SessionSchema,
    idleTimeout: 30 * 60 * 1000, // ended after 30 minutes without a request
    absoluteTimeout: 12 * 60 * 60 * 1000, // and after 12 hours however active
  };
}
