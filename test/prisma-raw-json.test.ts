import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { SQL } from 'bun';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaBunSql } from 'bunavel/prisma';
import { createPrismaTables, dropPrismaTables, PrismaClient } from './fixtures/prisma/client';

/*
 * JSON text in raw queries on PrismaBunSql, compared with @prisma/adapter-pg. Bun.sql would
 * store a string bound to a json/jsonb parameter as a JSON string; PrismaBunSql routes the
 * casts it recognizes through `text`, and must leave literals, identifiers and comments alone.
 *   TEST_PG_URL=postgres://postgres@127.0.0.1:5432/test
 */
const PG_URL = process.env.TEST_PG_URL;

if (process.env.TEST_REQUIRE_SERVICES && !PG_URL)
  throw new Error('TEST_PG_URL is required when TEST_REQUIRE_SERVICES is set');

const J = JSON.stringify({ a: 1 });

describe.skipIf(!PG_URL)('PrismaBunSql raw JSON parameters (TEST_PG_URL)', () => {
  let bun: PrismaClient;
  let pg: PrismaClient;

  beforeAll(async () => {
    const admin = new SQL(PG_URL!);

    await createPrismaTables(admin);
    await admin.close();
    bun = new PrismaClient({ adapter: new PrismaBunSql(PG_URL!) });
    pg = new PrismaClient({ adapter: new PrismaPg({ connectionString: PG_URL! }) });
  });

  afterEach(async () => {
    await bun.$executeRawUnsafe('truncate prisma_orders cascade');
  });

  afterAll(async () => {
    await bun.$disconnect();
    await pg.$disconnect();
    const admin = new SQL(PG_URL!);

    await dropPrismaTables(admin);
    await admin.close();
  });

  /** The same raw query through both adapters. */
  async function both(sql: string, ...args: unknown[]) {
    const [viaBun, viaPg] = await Promise.all([
      bun.$queryRawUnsafe(sql, ...args),
      pg.$queryRawUnsafe(sql, ...args),
    ]);

    return { viaBun, viaPg };
  }

  test.each([
    ['::jsonb', `select $1::jsonb as j, jsonb_typeof($1::jsonb) as t`],
    ['::json', `select $1::json as j, json_typeof($1::json) as t`],
    ['spacing and case', `select $1 :: JSONB as j, jsonb_typeof($1::Jsonb) as t`],
    ['quoted type', `select $1::"jsonb" as j, jsonb_typeof($1::"jsonb") as t`],
    [
      'schema-qualified',
      `select $1::pg_catalog.jsonb as j, jsonb_typeof($1::pg_catalog . jsonb) as t`,
    ],
    [
      'CAST()',
      `select cast($1 as jsonb) as j, jsonb_typeof(CAST( $1  AS  pg_catalog."jsonb" )) as t`,
    ],
  ])('a cast of JSON text is parsed, as with pg: %s', async (_label, sql) => {
    const { viaBun, viaPg } = await both(sql, J);

    expect(viaBun).toEqual([{ j: { a: 1 }, t: 'object' }]);
    expect(viaBun).toEqual(viaPg);
  });

  test('array casts: ::jsonb[] and CAST(... AS json[])', async () => {
    const sql = `select $1::jsonb[] as a, cast($2 as json[]) as b`;
    const { viaBun, viaPg } = await both(sql, [J, 'null'], [J, null]);

    expect(viaBun).toEqual([{ a: [{ a: 1 }, null], b: [{ a: 1 }, null] }]);
    expect(viaBun).toEqual(viaPg);
  });

  test.each([
    ['a string literal', `select 'cost $1::jsonb' as lit, $1::text as v`],
    ['an E-string with escapes', `select E'it\\'s $1::jsonb' as lit, $1::text as v`],
    [
      'a dollar-quoted body',
      `select $q$ $1::jsonb $q$ as lit, $$ $1::json $$ as lit2, $1::text as v`,
    ],
    ['a quoted identifier', `select 1 as "$1::json", $1::text as v`],
    ['a line comment', `select 1 as one -- $1::json\n, $1::text as v`],
    ['a nested block comment', `select 1 as one /* a /* $1::jsonb */ $1::json */, $1::text as v`],
  ])('text inside %s is left as it is', async (_label, sql) => {
    const { viaBun, viaPg } = await both(sql, 'x');

    expect(viaBun).toEqual(viaPg);
  });

  test('written with a cast, the object is stored, not a JSON string', async () => {
    await bun.$executeRaw`insert into prisma_orders (id, item, meta) values (1, 'a', ${J}::jsonb)`;
    await pg.$executeRaw`insert into prisma_orders (id, item, meta) values (2, 'b', ${J}::jsonb)`;
    const rows = await bun.$queryRaw<{ t: string }[]>`
      select jsonb_typeof(meta) as t from prisma_orders order by id`;

    expect(rows).toEqual([{ t: 'object' }, { t: 'object' }]);
  });

  test('known limitations (see the README): no cast, a bare use, numbers and booleans', async () => {
    // Inferred from context, with no cast: Bun.sql sends the text as a JSON string.
    const inferred = await both(`select jsonb_typeof($1) as t`, J);

    expect(inferred.viaPg).toEqual([{ t: 'object' }]);
    expect(inferred.viaBun).toEqual([{ t: 'string' }]);
    // One parameter both cast and bare: the cast makes it text, so the bare use compares text.
    await pg.$executeRawUnsafe(
      `insert into prisma_orders (id, item, meta) values (1, 'a', $1::jsonb)`,
      J,
    );
    const sql = `select count(*)::int as n from prisma_orders where meta = $1 and $1::jsonb is not null`;
    const mixed = await both(sql, J);

    expect(mixed.viaPg).toEqual([{ n: 1 }]);
    expect(mixed.viaBun).not.toEqual(mixed.viaPg);
    // Bun.sql binds numbers and booleans with a concrete type, which has no cast to jsonb.
    await expect(Promise.resolve(bun.$queryRawUnsafe(`select $1::jsonb as j`, 5))).rejects.toThrow(
      /cannot cast type integer to jsonb/,
    );
    expect(await bun.$queryRawUnsafe(`select $1::jsonb as j`, '5')).toEqual([{ j: 5 }]);
  });
});
