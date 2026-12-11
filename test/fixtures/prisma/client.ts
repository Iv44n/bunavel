import { statSync } from 'node:fs';
import type { SQL } from 'bun';
import type * as Generated from './generated/client';

/*
 * The Prisma client the suites use, generated from ./schema.prisma into ./generated (which is
 * gitignored) by `bun run prisma:generate`. Imported at runtime only after checking it is
 * there and newer than the schema, so a missing or stale client fails with the command to run.
 */
function modified(path: string): number | undefined {
  try {
    return statSync(new URL(path, import.meta.url)).mtimeMs;
  } catch {
    return undefined;
  }
}

// internal/class.ts holds the schema, so it is rewritten whenever the schema changes.
const generatedAt = modified('./generated/internal/class.ts');

if (generatedAt === undefined || generatedAt < modified('./schema.prisma')!)
  throw new Error(
    `The test Prisma client is ${generatedAt === undefined ? 'missing' : 'older than its schema'}:` +
      ' run `bun run prisma:generate`',
  );

const generated: typeof Generated = await import('./generated/client');

export const { PrismaClient, Prisma } = generated;
export type PrismaClient = Generated.PrismaClient;

/** The tables of ./schema.prisma, created fresh. */
export async function createPrismaTables(sql: SQL): Promise<void> {
  await sql
    .unsafe(
      `drop table if exists prisma_lines;
      drop table if exists prisma_orders;
      drop type if exists prisma_status;
      create type prisma_status as enum ('NEW', 'PAID');
      create table prisma_orders (
        id int primary key, item text not null unique, qty bigint not null default 1,
        price decimal(10, 2) not null default 0, meta jsonb, tags text[] not null default '{}',
        day date, at timestamptz(3) not null default now(), local timestamp(3),
        ratio double precision not null default 0, ok boolean not null default false,
        raw bytea, status prisma_status not null default 'NEW', ref uuid,
        ints int[] not null default '{}', real real, reals real[] not null default '{}',
        jsons jsonb[] not null default '{}'
      );
      create table prisma_lines (
        id serial primary key,
        "orderId" int not null references prisma_orders(id) on delete cascade,
        sku text not null
      );`,
    )
    .simple();
}

export async function dropPrismaTables(sql: SQL): Promise<void> {
  await sql
    .unsafe(
      'drop table if exists prisma_lines; drop table if exists prisma_orders; drop type if exists prisma_status;',
    )
    .simple();
}
