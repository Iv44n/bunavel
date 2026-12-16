import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { SQL } from 'bun';
import { Bunavel, Module, type Application } from 'bunavel';
import { DrizzleModule, InjectDrizzle } from 'bunavel/drizzle';
import { json, jsonb } from 'bunavel/drizzle/pg';
import { eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/bun-sql';
import type { BunSQLDatabase } from 'drizzle-orm/bun-sql/postgres';
import { integer, pgTable } from 'drizzle-orm/pg-core';
import { PG_URL, VALUES, stored as storedIn, tableName } from './fixtures/drizzle-json';
import { DRIZZLE_V1, byId, relational, type Relational } from './fixtures/drizzle-version';

/*
 * bunavel/drizzle/pg's `json()` and `jsonb()` on Bun.sql, against a real Postgres
 * (TEST_PG_URL): they store the value itself, where drizzle-orm 0.45's store a JSON string on
 * a prepared client (test/drizzle-json-upstream.test.ts). Runs on drizzle-orm 0.45 too
 * (test/drizzle-v0.test.ts).
 */
type Address = { city: string; lines: string[] };

const OURS = tableName('dz_json');
const ours = pgTable(OURS, {
  id: integer('id').primaryKey(),
  b: jsonb('b'),
  j: json('j'),
  address: jsonb('address').$type<Address>(),
  list: jsonb('list').array(),
});
const schema = { ours };

let client: SQL;
let db: BunSQLDatabase<Relational<typeof schema>>;

const stored = (id: number, value: unknown) => storedIn(client, OURS, id, value);

describe.skipIf(!PG_URL)('bunavel/drizzle/pg JSON columns on Bun.sql (TEST_PG_URL)', () => {
  beforeAll(async () => {
    client = new SQL({ url: PG_URL!, max: 2 });
    db = drizzle({ client, ...(await relational(schema)) });
    await client.unsafe(
      `create table "${OURS}" (id integer primary key, b jsonb, j json, address jsonb, list jsonb[])`,
    );
  });

  beforeEach(async () => {
    await client.unsafe(`truncate "${OURS}"`);
  });

  afterAll(async () => {
    await client.unsafe(`drop table if exists "${OURS}"`);
    await client.close();
  });

  for (const [name, value] of VALUES)
    test(`jsonb()/json() store and read a top-level ${name}`, async () => {
      await db.insert(ours).values({ id: 1, b: value, j: value });

      expect(await stored(1, value)).toMatchObject({ b_same: true, j_same: true });

      const [row] = await db.select({ b: ours.b, j: ours.j }).from(ours);

      expect(row).toEqual({ b: value, j: value });
    });

  test('a top-level null is SQL NULL, as with Drizzle', async () => {
    await db.insert(ours).values({ id: 1, b: null, j: null });
    const [row] = await client.unsafe(`select b is null as b, j is null as j from "${OURS}"`);

    expect(row).toEqual({ b: true, j: true });
    expect(await db.select({ b: ours.b, j: ours.j }).from(ours)).toEqual([{ b: null, j: null }]);
  });

  test('$type<T>(), ->> and @> in SQL, updates, filters and placeholders', async () => {
    const address: Address = { city: 'Lagos', lines: ['1 Marina'] };

    await db.insert(ours).values({ id: 1, address });

    const [typed] = await db.select({ address: ours.address }).from(ours);
    const city: string | undefined = typed!.address?.city;

    expect(city).toBe('Lagos');
    expect(
      await db
        .select({ id: ours.id })
        .from(ours)
        .where(sql`${ours.address}->>'city' = 'Lagos'`),
    ).toEqual([{ id: 1 }]);
    expect(
      await db
        .select({ id: ours.id })
        .from(ours)
        .where(sql`${ours.address} @> ${sql.param({ city: 'Lagos' }, ours.address)}`),
    ).toEqual([{ id: 1 }]);

    await db.update(ours).set({ b: 'moved' }).where(eq(ours.address, address));
    expect(await stored(1, 'moved')).toMatchObject({ b_type: 'string', b_same: true });

    const insert = db
      .insert(ours)
      .values({ id: sql.placeholder('id'), b: sql.placeholder('b') })
      .prepare('dz_json_insert');

    await insert.execute({ id: 2, b: 7 });
    expect(await stored(2, 7)).toMatchObject({ b_type: 'number', b_same: true });
  });

  test('reads values through relational queries (db.query)', async () => {
    const address: Address = { city: 'Abuja', lines: [] };

    await db.insert(ours).values({ id: 1, b: '42', j: [true], address });

    expect(await byId(db.query.ours, ours.id, 1)).toMatchObject({ b: '42', j: [true], address });
  });

  test(".array() fails on 0.45 (use drizzle-orm's jsonb().array()) and works on v1", async () => {
    const list = [{ a: 1 }, 'two', 3, true];
    const error = await db
      .insert(ours)
      .values({ id: 1, list })
      .then(
        () => undefined,
        (e: Error) => e,
      );

    if (DRIZZLE_V1) {
      expect(error).toBeUndefined();
      expect((await db.select({ list: ours.list }).from(ours))[0]!.list).toEqual(list);
    } else {
      // 0.45 builds the array literal from the markers: `{[object Object],...}`.
      expect(String((error?.cause as Error | undefined)?.message)).toContain(
        'invalid input syntax for type json',
      );
    }
  });

  test('stores the value on a client with prepare: false', async () => {
    const unprepared = new SQL({ url: PG_URL!, max: 1, prepare: false });

    try {
      const db2 = drizzle({ client: unprepared });

      for (const [i, [, value]] of VALUES.entries())
        await db2.insert(ours).values({ id: i + 1, b: value, j: value });

      for (const [i, [name, value]] of VALUES.entries())
        expect([name, await stored(i + 1, value)]).toMatchObject([
          name,
          { b_same: true, j_same: true },
        ]);
    } finally {
      await unprepared.close();
    }
  });

  test('stores the value through an injected DrizzleModule database', async () => {
    class Repo {
      @InjectDrizzle() readonly db!: BunSQLDatabase;
    }

    @Module({
      imports: [DrizzleModule.forRoot({ connection: { url: PG_URL!, max: 1 } })],
      providers: [Repo],
    })
    class AppModule {}
    const app: Application = await Bunavel.create(AppModule);

    try {
      await app.init();
      await app
        .get(Repo)
        .db.insert(ours)
        .values({ id: 1, b: { a: [1] }, j: 'x' });
      expect(await stored(1, { a: [1] })).toMatchObject({ b_type: 'object', b_same: true });
    } finally {
      await app.close();
    }
  });
});
