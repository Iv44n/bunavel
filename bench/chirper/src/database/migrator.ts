import { Injectable, inject } from 'bunavel';
import { Sql } from 'bunavel/sql';
import { migrations, type Migration } from './migrations';

/**
 * Runs the migrations that have not run yet, recording each in a `migrations` table, so running
 * it again against a database that keeps its data is a no-op.
 */
@Injectable()
export class Migrator {
  private readonly sql = inject(Sql);

  async run(all: Migration[] = migrations): Promise<string[]> {
    await this.sql.unsafe(`create table if not exists \`migrations\` (
      \`id\` int unsigned not null auto_increment primary key,
      \`migration\` varchar(255) not null,
      \`batch\` int not null
    ) default character set utf8mb4 collate 'utf8mb4_unicode_ci'`);

    const done = new Set(
      (await this.sql<{ migration: string }[]>`select migration from migrations`).map(
        (r) => r.migration,
      ),
    );
    const [last] = await this.sql<{ batch: number | null }[]>`
      select max(batch) as batch from migrations`;
    const batch = Number(last?.batch ?? 0) + 1;
    const ran: string[] = [];

    for (const migration of all) {
      if (done.has(migration.name)) continue;

      // MySQL commits DDL implicitly; the transaction keeps the seed's inserts together.
      await this.sql.begin(async (tx) => {
        await migration.up(tx);
        await tx`insert into migrations (migration, batch) values (${migration.name}, ${batch})`;
      });
      ran.push(migration.name);
    }

    return ran;
  }
}
