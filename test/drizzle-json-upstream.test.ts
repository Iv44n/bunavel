import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { SQL } from 'bun';
import { drizzle } from 'drizzle-orm/bun-sql';
import type { BunSQLDatabase } from 'drizzle-orm/bun-sql/postgres';
import { integer, json, jsonb, pgTable } from 'drizzle-orm/pg-core';
import { PG_URL, VALUES, stored, tableName } from './fixtures/drizzle-json';
import { DRIZZLE_V1 } from './fixtures/drizzle-version';

/*
 * drizzle-orm's own `json()` and `jsonb()` on Bun.sql, against a real Postgres (TEST_PG_URL):
 * what bunavel/drizzle/pg's columns are for, and where Drizzle's are fine. On 0.45 they send
 * `JSON.stringify(value)`, which a prepared Bun.sql client JSON-encodes again; v1 binds
 * `sql.json()` (test/drizzle-v0.test.ts runs this file on 0.45).
 */
const TABLE = tableName('dz_json_up');
const theirs = pgTable(TABLE, {
  id: integer('id').primaryKey(),
  b: jsonb('b'),
  j: json('j'),
  list: jsonb('list').array(),
});

let client: SQL;
let db: BunSQLDatabase;

describe.skipIf(!PG_URL)("drizzle-orm's json()/jsonb() on Bun.sql (TEST_PG_URL)", () => {
  beforeAll(async () => {
    client = new SQL({ url: PG_URL!, max: 2 });
    db = drizzle({ client });
    await client.unsafe(
      `create table "${TABLE}" (id integer primary key, b jsonb, j json, list jsonb[])`,
    );
  });

  beforeEach(async () => {
    await client.unsafe(`truncate "${TABLE}"`);
  });

  afterAll(async () => {
    await client.unsafe(`drop table if exists "${TABLE}"`);
    await client.close();
  });

  test('a prepared client stores a JSON string on 0.45 (encoded twice)', async () => {
    await db.insert(theirs).values({ id: 1, b: { city: 'Lagos' }, j: [1, 2] });
    const row = await stored(client, TABLE, 1, { city: 'Lagos' });
    const [{ city }] = await client.unsafe(`select b->>'city' as city from "${TABLE}"`);

    if (DRIZZLE_V1) {
      expect(row).toMatchObject({ b_type: 'object', b_same: true });
      expect(city).toBe('Lagos');
    } else {
      expect(row).toMatchObject({ b_type: 'string', j_type: 'string', b_same: false });
      expect(city).toBeNull();
      // Drizzle's reader parses the string back, which hides it:
      expect(await db.select({ b: theirs.b, j: theirs.j }).from(theirs)).toEqual([
        { b: { city: 'Lagos' }, j: [1, 2] },
      ]);
    }
  });

  test.skipIf(DRIZZLE_V1)(
    "0.45's reader turns a stored JSON string that is JSON text into that value",
    async () => {
      await client.unsafe(`insert into "${TABLE}" (id, b) values (1, '"42"'::jsonb)`);

      expect((await db.select().from(theirs))[0]!.b).toBe(42); // the column holds the string "42"
    },
  );

  test('a client with prepare: false stores the value (Bun sends the string as it is)', async () => {
    const unprepared = new SQL({ url: PG_URL!, max: 1, prepare: false });

    try {
      const db2 = drizzle({ client: unprepared });

      for (const [i, [, value]] of VALUES.entries())
        await db2.insert(theirs).values({ id: i + 1, b: value, j: value });

      for (const [i, [name, value]] of VALUES.entries())
        expect([name, await stored(client, TABLE, i + 1, value)]).toMatchObject([
          name,
          { b_same: true, j_same: true },
        ]);
    } finally {
      await unprepared.close();
    }
  });

  test('jsonb().array() stores each element as its value', async () => {
    const list = [{ a: 1 }, 'two', 3, true, [4]];

    await db.insert(theirs).values({ id: 1, list });
    const [row] = await client.unsafe(
      `select array(select jsonb_typeof(e) from unnest(list) e) as types,
              list = $1::text::jsonb[] as same
         from "${TABLE}"`,
      [`{${list.map((v) => JSON.stringify(JSON.stringify(v))).join(',')}}`],
    );

    expect(row).toEqual({ types: ['object', 'string', 'number', 'boolean', 'array'], same: true });
    expect((await db.select({ list: theirs.list }).from(theirs))[0]!.list).toEqual(list);
  });
});
