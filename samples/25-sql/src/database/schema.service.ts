import { Injectable, inject, type OnModuleInit } from 'bunavel';
import { Sql } from 'bunavel/sql';

/** Creates the tables at boot. A real app would run migrations instead. */
@Injectable()
export class SchemaService implements OnModuleInit {
  private readonly sql = inject(Sql);

  async onModuleInit() {
    // Without parameters, sql.file() may hold several statements.
    await this.sql.file(`${import.meta.dir}/schema.sql`);
  }
}
