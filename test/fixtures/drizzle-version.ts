/*
 * The Drizzle suites run on the installed drizzle-orm (0.45) and, with TEST_DRIZZLE_V1=1, on
 * v1 in a scratch install (test/fixtures/drizzle-v1.ts). v1 swapped `schema` for
 * `relations: defineRelations(schema)` and object filters in `db.query`; these helpers keep
 * one suite for both. The suites typecheck against 0.45's types.
 */

/** Whether the drizzle-orm loaded is v1 (it has the Bun.sql MySQL driver). */
// @ts-ignore drizzle-orm v1 only
export const DRIZZLE_V1: boolean = await import('drizzle-orm/bun-sql/mysql').then(
  () => true,
  () => false,
);

if (process.env.EXPECT_DRIZZLE_V1 && !DRIZZLE_V1)
  throw new Error('EXPECT_DRIZZLE_V1 is set, but the drizzle-orm loaded is not v1');

/** `{ schema }` for 0.x, `{ relations: defineRelations(schema) }` for v1, typed as 0.x's. */
export async function relational<S extends Record<string, unknown>>(
  schema: S,
): Promise<{ schema: S }> {
  if (!DRIZZLE_V1) return { schema };

  const { defineRelations } = (await import('drizzle-orm')) as unknown as {
    defineRelations(schema: S): unknown;
  };

  return { relations: defineRelations(schema) } as unknown as { schema: S };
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
