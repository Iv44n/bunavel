import { Injectable, inject, type OnModuleInit } from 'bunavel';
import { Sql } from 'bunavel/sql';

/**
 * Creates the app's tables at boot; a real app would run migrations. The outbox creates its own
 * two tables outside production, and `outboxSchemaSql('postgres')` returns their DDL.
 */
@Injectable()
export class SchemaService implements OnModuleInit {
  private readonly sql = inject(Sql);

  async onModuleInit() {
    await this.sql.file(`${import.meta.dir}/schema.sql`);
  }
}
