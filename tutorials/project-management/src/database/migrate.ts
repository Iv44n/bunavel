import { SQL } from 'bun';
import { loadConfig } from 'bunavel/config';
import { drizzle } from 'drizzle-orm/bun-sql';
import { migrate } from 'drizzle-orm/bun-sql/migrator';
import { AppConfig } from '../config/app.config';

/**
 * Applies the migrations in `migrationsFolder` that the database hasn't run yet, in order, in
 * one transaction. drizzle-orm records them in drizzle.__drizzle_migrations, so running it
 * again changes nothing. The default folder is drizzle/ under the working directory: run it
 * from the app folder, like drizzle-kit.
 */
export async function runMigrations(url: string, migrationsFolder = 'drizzle'): Promise<void> {
  const client = new SQL(url, { max: 1 });

  try {
    await migrate(drizzle({ client }), { migrationsFolder });
  } finally {
    await client.close();
  }
}

// `bun run migrate` locally, `bun dist/migrate.js` in the container. AppConfig validates the
// environment as the app does: DATABASE_URL is required in production.
if (import.meta.main) {
  const config = await loadConfig(AppConfig, process.env);

  await runMigrations(config.DATABASE_URL);
  console.log('Migrations applied');
}
