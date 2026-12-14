import { Injectable, inject, type OnApplicationShutdown } from 'bunavel';
import { Pool } from 'pg';
import { AppConfig } from '../config/app.config';

/**
 * A `pg` pool for Better Auth, whose Kysely adapter speaks to Postgres through it. The app's
 * own queries use Bun's SQL client (SqlModule); both point at the same database.
 */
@Injectable()
export class PgPool extends Pool implements OnApplicationShutdown {
  constructor() {
    super({ connectionString: inject(AppConfig).DATABASE_URL, max: 5 });
  }

  async onApplicationShutdown() {
    await this.end();
  }
}
