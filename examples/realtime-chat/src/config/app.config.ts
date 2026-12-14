import { defineConfig } from 'bunavel/config';
import { z } from 'zod';

const DEV_REDIS_URL = 'redis://localhost:6379';

const EnvSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
    PORT: z.coerce.number().int().min(0).default(3000),
    REDIS_URL: z.url().optional(),
    REDIS_PREFIX: z
      .string()
      .regex(/^[a-z0-9_-]+$/)
      .default('chat'),
    // Sign-up and sign-in attempts per client IP per minute.
    AUTH_RATE_LIMIT: z.coerce.number().int().min(1).default(10),
    // Proxies in front of the app (a load balancer: 1), so the client IP is read from
    // X-Forwarded-For. 0 trusts no header: the socket address is the client.
    TRUST_PROXY: z.coerce.number().int().min(0).max(10).default(0),
  })
  .transform((env, ctx) => {
    if (env.REDIS_URL) return { ...env, REDIS_URL: env.REDIS_URL };

    // A local default is handy in development; production must name its Redis.
    if (env.NODE_ENV === 'production') {
      ctx.addIssue({ code: 'custom', path: ['REDIS_URL'], message: 'Required in production' });

      return z.NEVER;
    }

    return { ...env, REDIS_URL: DEV_REDIS_URL };
  });

export class AppConfig extends defineConfig(EnvSchema) {}
