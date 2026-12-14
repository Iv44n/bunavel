import { Injectable, inject, type OnModuleInit } from 'bunavel';
import { Sql } from 'bunavel/sql';

/**
 * Creates the shop's own tables at boot, in SQL that Postgres and SQLite both accept. A real app
 * would use migrations; the outbox and webhook tables are created by their modules.
 */
@Injectable()
export class SchemaService implements OnModuleInit {
  private readonly sql = inject(Sql);

  async onModuleInit() {
    await this.sql`
      create table if not exists orders (
        id text primary key,
        partner_id text not null,
        item text not null,
        status text not null,
        payment_id text
      )`;
  }
}
