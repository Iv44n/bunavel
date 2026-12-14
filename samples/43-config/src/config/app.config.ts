import { defineConfig } from 'bunavel/config';
import { z } from 'zod';

/** The placeholder from .env.example: fine in development, refused in production. */
export const PLACEHOLDER_API_KEY = 'change-me-please';

/** Top-level settings, read from the environment under their own names. */
const AppEnvSchema = z
  .object({
    PORT: z.coerce.number().int().min(0).max(65_535).default(3000),
    NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
    APP_NAME: z.string().min(1).default('Cats API'),
    API_KEY: z.string().min(10),
    // "adoption, search" becomes ['adoption', 'search'].
    FEATURES: z
      .string()
      .default('')
      .transform((s) =>
        s
          .split(',')
          .map((f) => f.trim())
          .filter(Boolean),
      ),
  })
  .superRefine((env, ctx) => {
    if (env.NODE_ENV === 'production' && env.API_KEY === PLACEHOLDER_API_KEY) {
      ctx.addIssue({
        code: 'custom',
        path: ['API_KEY'],
        message: 'Set a real API key in production',
      });
    }
  });

export class AppConfig extends defineConfig(AppEnvSchema) {}
