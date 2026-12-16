// The built-in database error mapping sees through query builders that wrap the driver's
// error as their `cause` (Drizzle's DrizzleQueryError): constraint violations from Drizzle
// queries answer 409/422 like raw Bun.sql and bun:sqlite ones.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { SQL } from 'bun';
import { Bunavel, Controller, Get, Module, classifySqlError, sqlErrors } from 'bunavel';
import { drizzle as drizzlePg } from 'drizzle-orm/bun-sql';
import { drizzle as drizzleSqlite } from 'drizzle-orm/bun-sqlite';
import { DrizzleQueryError } from 'drizzle-orm/errors';
import { integer as pgInt, pgTable, text as pgText } from 'drizzle-orm/pg-core';
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

const PG_URL = process.env.TEST_PG_URL;

/** The rejection of `query`, which must fail. */
async function failure(query: PromiseLike<unknown>): Promise<unknown> {
  try {
    await query;
  } catch (error) {
    return error;
  }

  throw new Error('expected the query to fail');
}

describe('wrapped errors', () => {
  test('a DrizzleQueryError is classified by the driver error it holds; an app error is not', () => {
    const db = new Database(':memory:');

    db.run('create table t (id integer primary key)');
    db.run('insert into t values (1)');
    let raw: unknown;

    try {
      db.run('insert into t values (1)');
    } catch (error) {
      raw = error;
    }

    const drizzle = new DrizzleQueryError('insert into t values (?)', [1], raw as Error);
    const map = sqlErrors({ expose: true, onMappedError: () => {} });

    expect(classifySqlError(drizzle)).toBe('unique');
    expect(classifySqlError(new DrizzleQueryError('select 1', [], new Error('other')))).toBe(
      undefined,
    );

    // expose describes the driver's error, not the wrapper.
    const mapped = map(drizzle, {} as never);

    expect(mapped?.status).toBe(409);
    expect(mapped?.body).toMatchObject({ code: 'SQLITE_CONSTRAINT_PRIMARYKEY' });

    // The app's own error with a database error as its cause stays unmapped (a 500).
    const own = new Error('Could not save the order', { cause: raw });

    expect(classifySqlError(own)).toBeUndefined();
    expect(map(own, {} as never)).toBeUndefined();
    expect(classifySqlError(new Error('outer', { cause: drizzle }))).toBeUndefined();

    // A minified build renames the class: the wrapper is still recognised by its shape.
    class A extends Error {
      constructor(
        readonly query: string,
        readonly params: unknown[],
        cause: unknown,
      ) {
        super(`Failed query: ${query}`, { cause });
      }
    }

    expect(classifySqlError(new A('insert into t values (?)', [1], raw))).toBe('unique');
    db.close();
  });
});

describe('Drizzle on bun:sqlite', () => {
  const sqlite = new Database(':memory:');
  const owners = sqliteTable('owners', { id: integer('id').primaryKey(), name: text('name') });
  const cats = sqliteTable('cats', {
    id: integer('id').primaryKey(),
    ownerId: integer('owner_id').references(() => owners.id),
  });
  const db = drizzleSqlite({ client: sqlite });

  beforeAll(() => {
    sqlite.run('pragma foreign_keys = on');
    sqlite.run('create table owners (id integer primary key, name text unique)');
    sqlite.run(
      'create table cats (id integer primary key, owner_id integer references owners(id))',
    );
    sqlite.run("insert into owners values (1, 'ada')");
  });

  afterAll(() => sqlite.close());

  test('unique and foreign-key violations are classified', async () => {
    const unique = await failure(db.insert(owners).values({ id: 2, name: 'ada' }));
    const orphan = await failure(db.insert(cats).values({ id: 1, ownerId: 9 }));

    // Wrapped in a DrizzleQueryError or not, depending on the drizzle-orm version.
    expect(classifySqlError(unique)).toBe('unique');
    // SQLite reports one code for both directions.
    expect(classifySqlError(orphan)).toBe('foreignKey');
  });
});

describe.skipIf(!PG_URL)('Drizzle on Postgres (TEST_PG_URL)', () => {
  const run = Bun.randomUUIDv7().replaceAll('-', '').slice(-10);
  const OWNERS = `dz_err_owners_${run}`;
  const CATS = `dz_err_cats_${run}`;
  const owners = pgTable(OWNERS, { id: pgInt('id').primaryKey(), name: pgText('name') });
  const cats = pgTable(CATS, { id: pgInt('id').primaryKey(), ownerId: pgInt('owner_id') });
  const client = new SQL(PG_URL!);
  const db = drizzlePg({ client });

  beforeAll(async () => {
    await client.unsafe(`create table ${OWNERS} (id int primary key, name text unique)`);
    await client.unsafe(
      `create table ${CATS} (id int primary key, owner_id int references ${OWNERS}(id))`,
    );
    await client.unsafe(`insert into ${OWNERS} values (1, 'ada')`);
    await client.unsafe(`insert into ${CATS} values (1, 1)`);
  });

  afterAll(async () => {
    await client.unsafe(`drop table if exists ${CATS}; drop table if exists ${OWNERS}`).simple();
    await client.close();
  });

  test('unique and both foreign-key directions are classified', async () => {
    const unique = await failure(db.insert(owners).values({ id: 2, name: 'ada' }));

    expect(unique).toBeInstanceOf(DrizzleQueryError);
    expect(classifySqlError(unique)).toBe('unique');
    expect(classifySqlError(await failure(db.insert(cats).values({ id: 2, ownerId: 9 })))).toBe(
      'missingReference',
    );
    expect(classifySqlError(await failure(db.delete(owners)))).toBe('foreignKey');
  });

  test('the default mapping answers a Drizzle unique violation with 409, not 500', async () => {
    @Controller('owners')
    class OwnersController {
      @Get('duplicate')
      duplicate() {
        return db.insert(owners).values({ id: 3, name: 'ada' });
      }
    }

    @Module({ controllers: [OwnersController] })
    class AppModule {}

    await using app = await Bunavel.create(AppModule);
    const res = await app.handle(new Request('http://app/owners/duplicate'));

    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ statusCode: 409, message: 'Already exists' });
  });
});
