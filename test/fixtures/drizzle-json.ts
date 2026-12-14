import type { SQL } from 'bun';

/*
 * Shared by test/drizzle-json.test.ts (bunavel/drizzle/pg's columns) and
 * test/drizzle-json-upstream.test.ts (drizzle-orm's own), both on a real Postgres.
 */

export const PG_URL = process.env.TEST_PG_URL;

if (process.env.TEST_REQUIRE_SERVICES && !PG_URL)
  throw new Error('TEST_REQUIRE_SERVICES is set but TEST_PG_URL is not');

/** Top-level values of every JSON type, and strings that are JSON text themselves. */
export const VALUES: [string, unknown][] = [
  ['object', { city: 'Lagos', nested: { n: 1, ok: true, none: null } }],
  ['array', [1, 'two', { three: 3 }, null]],
  ['empty object', {}],
  ['empty array', []],
  ['string', 'hello'],
  ['string of JSON object text', '{"a":1}'],
  ['string of number text', '42'],
  ['string of boolean text', 'true'],
  ['integer', 42],
  ['negative float', -1.5],
  ['zero', 0],
  ['true', true],
  ['false', false],
];

export type Stored = { b_type: string; j_type: string; b_same: boolean; j_same: boolean };

/**
 * What Postgres holds in the `b jsonb` and `j json` columns of row `id`: their JSON type, and
 * whether each equals `value` as Postgres parses `JSON.stringify(value)`.
 */
export async function stored(client: SQL, table: string, id: number, value: unknown) {
  const [row] = await client.unsafe(
    `select jsonb_typeof(b) as b_type, json_typeof(j) as j_type,
            b = $2::text::jsonb as b_same, j::text::jsonb = $2::text::jsonb as j_same
       from "${table}" where id = $1`,
    [id, JSON.stringify(value)],
  );

  return row as Stored;
}

/** A unique table name for this run. */
export function tableName(prefix: string): string {
  return `${prefix}_${Bun.randomUUIDv7().replaceAll('-', '').slice(-10)}`;
}
