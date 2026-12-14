import { Injectable, inject, type OnModuleInit } from 'bunavel';
import { Sql } from 'bunavel/sql';
// Imported as text, so `bun run build` inlines it into the bundle.
import schema from './schema.sql' with { type: 'text' };

/**
 * Creates the tables at boot if they are missing. That keeps the tutorial to one command; a
 * production app runs migrations instead (the statements in schema.sql are the first one).
 */
@Injectable()
export class SchemaService implements OnModuleInit {
  private readonly sql = inject(Sql);

  async onModuleInit() {
    await this.sql.unsafe(schema);
  }
}
