import { Injectable, inject, type OnModuleInit } from 'bunavel';
import { Sql } from 'bunavel/sql';
import { SCHEMA } from './schema';

/** Creates the tables at boot. */
@Injectable()
export class SchemaService implements OnModuleInit {
  private readonly sql = inject(Sql);

  async onModuleInit() {
    // Without parameters, unsafe() may run several statements at once.
    await this.sql.unsafe(SCHEMA);
  }
}
