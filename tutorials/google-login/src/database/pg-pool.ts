import { Injectable, inject, type OnApplicationShutdown } from 'bunavel';
import { InjectLogger, type Logger } from 'bunavel/logger';
import { Pool } from 'pg';
import { AppConfig } from '../config/app.config';

/**
 * A `pg` pool for Better Auth, whose Kysely adapter speaks to Postgres through it. The app's
 * own queries use Bun's SQL client (SqlModule); both point at the same database.
 */
@Injectable()
export class PgPool extends Pool implements OnApplicationShutdown {
  @InjectLogger() private readonly logger!: Logger;

  constructor() {
    super({ connectionString: inject(AppConfig).DATABASE_URL, max: 5 });
    // A connection the server drops (a restart, a failover) is reported here and replaced on the
    // next query. pg throws an error event nobody listens to, which would end the process.
    this.on('error', (error) => {
      if (!this.ending) this.logger.warn(`Postgres dropped an idle connection: ${error.message}`);
    });
  }

  async onApplicationShutdown() {
    await this.end();
  }
}
