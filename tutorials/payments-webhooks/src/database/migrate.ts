import { SQL } from 'bun';
import { drizzle } from 'drizzle-orm/bun-sql';
import { migrate } from 'drizzle-orm/bun-sql/migrator';
import { databaseUrl } from './database-url';

/**
 * Applies the migrations in `migrationsFolder` that the database hasn't run yet, in one
 * transaction. Drizzle records the applied ones in `drizzle.__drizzle_migrations`.
 */
export async function runMigrations(url: string, migrationsFolder = 'drizzle'): Promise<void> {
  const client = new SQL(url, { max: 1 });

  try {
    await migrate(drizzle({ client }), { migrationsFolder });
  } finally {
    await client.close();
  }
}

// `bun run migrate` (or `bun dist/migrate.js` in production), from the app's folder.
if (import.meta.main) {
  await runMigrations(databaseUrl());
  console.log('Migrations applied');
}
