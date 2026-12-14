import { SQL } from 'bun';
import { drizzle } from 'drizzle-orm/bun-sql';
import { migrate } from 'drizzle-orm/bun-sql/migrator';
import { databaseUrl } from './database-url';

/**
 * Applies the migrations in drizzle/ that the database hasn't run yet, in order, in one
 * transaction. drizzle-orm records them in drizzle.__drizzle_migrations, so running it again
 * changes nothing. Run it from the app folder, like drizzle-kit.
 */
export async function runMigrations(url: string, migrationsFolder = 'drizzle'): Promise<void> {
  const client = new SQL(url, { max: 1 });

  try {
    await migrate(drizzle({ client }), { migrationsFolder });
  } finally {
    await client.close();
  }
}

// `bun run migrate` locally, `bun dist/migrate.js` in the container.
if (import.meta.main) {
  await runMigrations(databaseUrl());
  console.log('Migrations applied');
}
