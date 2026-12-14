import { defineConfig } from 'drizzle-kit';

// `bunx drizzle-kit generate` writes a migration for each schema change into drizzle/.
export default defineConfig({
  dialect: 'postgresql',
  schema: './src/database/schema.ts',
  out: './drizzle',
});
