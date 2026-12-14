import { defineConfig } from 'drizzle-kit';

// `bunx drizzle-kit generate` compares the schema with the last snapshot in ./drizzle and
// writes the SQL migration for the difference. It needs no database.
export default defineConfig({
  dialect: 'postgresql',
  schema: './src/database/schema.ts',
  out: './drizzle',
});
