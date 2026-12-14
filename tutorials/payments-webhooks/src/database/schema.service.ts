import { Injectable, inject, type OnModuleInit } from 'bunavel';
import { Sql } from 'bunavel/sql';
// Imported as text, so `bunavel build` bundles the schema into dist/main.js.
import schema from './schema.sql' with { type: 'text' };

/** Creates the tables at boot (`create table if not exists`). */
@Injectable()
export class SchemaService implements OnModuleInit {
  private readonly sql = inject(Sql);

  async onModuleInit() {
    // Without parameters, one call may hold several statements.
    await this.sql.unsafe(schema);
  }
}
