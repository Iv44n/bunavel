import { defineConfig } from 'bunavel/config';
import { z } from 'zod';

const DEV_DATABASE_URL = 'postgres://bunavel:bunavel@localhost:5432/project_management';

const EnvSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
    PORT: z.coerce.number().int().min(0).default(3000),
    DATABASE_URL: z.url().optional(),
    // Sign-up and sign-in attempts per client IP per minute.
    AUTH_RATE_LIMIT: z.coerce.number().int().min(1).default(10),
    // Proxies in front of the app (a load balancer: 1), so the client IP is read from
    // X-Forwarded-For. 0 trusts no header: the socket address is the client.
    TRUST_PROXY: z.coerce.number().int().min(0).max(10).default(0),
    REMINDER_LEAD_MINUTES: z.coerce.number().int().min(1).max(10_080).default(60),
  })
  .transform((env, ctx) => {
    if (env.DATABASE_URL) return { ...env, DATABASE_URL: env.DATABASE_URL };

    // A local default is handy in development, but production must say where its data lives.
    if (env.NODE_ENV === 'production') {
      ctx.addIssue({ code: 'custom', path: ['DATABASE_URL'], message: 'Required in production' });

      return z.NEVER;
    }

    return { ...env, DATABASE_URL: DEV_DATABASE_URL };
  });

export class AppConfig extends defineConfig(EnvSchema) {}
