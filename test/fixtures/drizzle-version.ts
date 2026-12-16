/*
 * The Drizzle suites run on the installed drizzle-orm (v1) and, with TEST_DRIZZLE_V0=1, on
 * 0.45 in a scratch install (test/fixtures/drizzle-v0.ts). v1 swapped `schema` for
 * `relations: defineRelations(schema)` and object filters in `db.query`; these helpers keep
 * one suite for both. The suites typecheck against v1's types.
 */

import type { ExtractTablesFromSchema, ExtractTablesWithRelations } from 'drizzle-orm';

/** Whether the drizzle-orm loaded is v1 (it has the Bun.sql MySQL driver). */
// @ts-ignore drizzle-orm v1 only
export const DRIZZLE_V1: boolean = await import('drizzle-orm/bun-sql/mysql').then(
  () => true,
  () => false,
);

if (process.env.EXPECT_DRIZZLE_V0 && DRIZZLE_V1)
  throw new Error('EXPECT_DRIZZLE_V0 is set, but the drizzle-orm loaded is v1');

/** What v1's `defineRelations(schema)` returns: the type parameter of a v1 database. */
export type Relational<S extends Record<string, unknown>> = ExtractTablesWithRelations<
  {},
  ExtractTablesFromSchema<S>
>;

/** `{ schema }` for 0.x, `{ relations: defineRelations(schema) }` for v1, typed as v1's. */
export async function relational<S extends Record<string, unknown>>(
  schema: S,
): Promise<{ relations: Relational<S> }> {
  if (!DRIZZLE_V1) return { schema } as unknown as { relations: Relational<S> };

  const { defineRelations } = await import('drizzle-orm');

  return { relations: defineRelations(schema) as unknown as Relational<S> };
}

/** `findFirst` by id: an `eq()` filter on 0.x, an object filter on v1. */
export function byId<T>(
  query: { findFirst(config: never): Promise<T> },
  column: unknown,
  id: number,
): Promise<T> {
  return DRIZZLE_V1
    ? query.findFirst({ where: { id } } as never)
    : import('drizzle-orm').then(({ eq }) =>
        query.findFirst({ where: eq(column as never, id) } as never),
      );
}
