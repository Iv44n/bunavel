import type { SQL } from 'bun';

export interface Migration {
  name: string;
  up(sql: SQL): Promise<void>;
}

const TIMESTAMP = '2026-01-01 00:00:00';

/** The chirper schema and seed (10 authors, 200 chirps), in the order they run. */
export const migrations: Migration[] = [
  {
    name: '2026_11_17_000000_create_chirper_tables',
    async up(sql) {
      await sql.unsafe(`create table \`authors\` (
        \`id\` bigint unsigned not null auto_increment primary key,
        \`username\` varchar(255) not null,
        \`created_at\` datetime(6) null,
        \`updated_at\` datetime(6) null
      ) default character set utf8mb4 collate 'utf8mb4_unicode_ci'`);
      await sql.unsafe(`create table \`chirps\` (
        \`id\` bigint unsigned not null auto_increment primary key,
        \`text\` varchar(255) not null,
        \`author_id\` bigint unsigned not null,
        \`created_at\` datetime(6) null,
        \`updated_at\` datetime(6) null,
        constraint \`chirps_author_id_foreign\` foreign key (\`author_id\`) references \`authors\` (\`id\`)
      ) default character set utf8mb4 collate 'utf8mb4_unicode_ci'`);
    },
  },
  {
    name: '2026_11_17_000001_seed_chirper_data',
    async up(sql) {
      const authors = Array.from({ length: 10 }, (_, i) => ({
        id: i + 1,
        username: `author${i + 1}`,
        created_at: TIMESTAMP,
        updated_at: TIMESTAMP,
      }));
      const chirps = Array.from({ length: 200 }, (_, i) => ({
        id: i + 1,
        text: `Chirp ${i + 1}`,
        author_id: (i % 10) + 1,
        created_at: TIMESTAMP,
        updated_at: TIMESTAMP,
      }));

      await sql`insert into authors ${sql(authors)}`;
      await sql`insert into chirps ${sql(chirps)}`;
    },
  },
];
