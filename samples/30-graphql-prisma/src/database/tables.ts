import type { SQL } from 'bun';

/**
 * The tables of prisma/schema.prisma, created in their own Postgres schema. A real app would
 * use `prisma migrate`; the sample keeps the DDL here so it runs with no migration history.
 */
export async function createTables(sql: SQL, schema: string): Promise<void> {
  const s = `"${schema.replaceAll('"', '""')}"`;

  await sql
    .unsafe(
      `create schema if not exists ${s};
      create table if not exists ${s}.owners (
        id serial primary key,
        name text not null unique,
        "catCount" int not null default 0
      );
      create table if not exists ${s}.cats (
        id serial primary key,
        name text not null,
        age int not null,
        "ownerId" int references ${s}.owners(id)
      );`,
    )
    .simple();
}

/** Empties the tables and adds two owners and three cats. */
export async function seed(sql: SQL, schema: string): Promise<void> {
  const s = `"${schema.replaceAll('"', '""')}"`;

  await sql
    .unsafe(
      `truncate ${s}.cats, ${s}.owners restart identity;
      insert into ${s}.owners (name, "catCount") values ('Ada', 2), ('Grace', 1);
      insert into ${s}.cats (name, age, "ownerId") values ('Tom', 3, 1), ('Felix', 5, 2), ('Mittens', 1, 1);`,
    )
    .simple();
}

export async function dropTables(sql: SQL, schema: string): Promise<void> {
  await sql.unsafe(`drop schema if exists "${schema.replaceAll('"', '""')}" cascade`).simple();
}
