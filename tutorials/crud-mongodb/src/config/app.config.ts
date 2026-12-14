import { defineConfig } from 'bunavel/config';
import { z } from 'zod';

const EnvSchema = z.object({
  PORT: z.coerce.number().int().default(3000),
  // The database name is part of the URL (here `catalog`).
  MONGO_URL: z.string().startsWith('mongodb').default('mongodb://localhost:27017/catalog'),
});

/** The environment, validated at boot. A missing or invalid variable stops the app. */
export class AppConfig extends defineConfig(EnvSchema) {}
