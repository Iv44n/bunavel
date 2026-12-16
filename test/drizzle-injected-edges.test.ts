import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { SQL } from 'bun';
import { Module, type Class } from 'bunavel';
import {
  DrizzleModule,
  InjectDrizzle,
  Transactional,
  drizzleInMemory,
  getDrizzleToken,
  getTransactionHostToken,
  transactionAware,
} from 'bunavel/drizzle';
import { drizzle as pgDrizzle } from 'drizzle-orm/bun-sql';
import type { BunSQLDatabase } from 'drizzle-orm/bun-sql/postgres';
import type { SQLiteBunDatabase } from 'drizzle-orm/bun-sqlite';
import { integer, pgTable, text } from 'drizzle-orm/pg-core';
import { integer as int, sqliteTable, text as txt } from 'drizzle-orm/sqlite-core';
import { Test, type TestingModule } from 'bunavel/testing';
import { relational, type Relational } from './fixtures/drizzle-version';

/*
 * The injected Drizzle database's edges: relational queries and $count in a transaction, test
 * overrides. bun:sqlite runs without services; Postgres needs TEST_PG_URL.
 */
const PG_URL = process.env.TEST_PG_URL;

if (process.env.TEST_REQUIRE_SERVICES && !PG_URL)
  throw new Error('TEST_PG_URL is required when TEST_REQUIRE_SERVICES is set');

const TABLE = `dz_edges_${Bun.randomUUIDv7().replaceAll('-', '').slice(-10)}`;
const orders = pgTable(TABLE, { id: integer('id').primaryKey(), item: text('item').notNull() });
const notes = sqliteTable('notes', { id: int('id').primaryKey(), item: txt('item').notNull() });
const pgSchema = await relational({ orders });

type Pg = BunSQLDatabase<Relational<{ orders: typeof orders }>>;
type Lite = SQLiteBunDatabase;

class Orders {
  @InjectDrizzle() readonly db!: Pg;

  @Transactional()
  async place(id: number, fail = false) {
    await this.db.insert(orders).values({ id, item: `item ${id}` });

    if (fail) throw new Error('declined');
  }

  async ids() {
    return (await this.db.select({ id: orders.id }).from(orders).orderBy(orders.id)).map(
      (r) => r.id,
    );
  }
}

class Notes {
  @InjectDrizzle('lite') readonly db!: Lite;

  @Transactional('lite')
  async write(id: number, gate?: Promise<void>) {
    await this.db.insert(notes).values({ id, item: 'x' });
    await gate;
  }
}

const apps: TestingModule[] = [];
const unreachable = 'postgres://nobody@127.0.0.1:1/none';

async function boot(imports: unknown[], service: Class, name?: string, override?: unknown) {
  @Module({ imports: imports as Class[], providers: [service] })
  class AppModule {}
  const builder = Test.createTestingModule(AppModule);
  const app = await (
    override === undefined
      ? builder
      : builder.overrideProvider(getDrizzleToken(name)).useValue(override as never)
  ).compile();

  apps.push(app);
  await app.init();

  return app;
}

afterEach(async () => {
  while (apps.length) await apps.pop()!.close();
});

test('drizzleInMemory() follows with the host of the name and options it replaces', async () => {
  const app = await boot(
    [DrizzleModule.forRoot({ name: 'lite', connection: unreachable, acquireTimeout: 30 })],
    Notes,
    'lite',
    await drizzleInMemory({ setup: (c) => c.run('create table notes (id int, item text)') }),
  );
  const svc = app.get(Notes);
  const host = app.get(getTransactionHostToken('lite'));
  let open!: () => void;
  const first = svc.write(1, new Promise<void>((resolve) => (open = resolve)));

  expect(host.name).toBe('lite');
  await expect(svc.write(2)).rejects.toThrow(/DrizzleTransactionHost\(lite\): waited 30ms/);
  open();
  await first;
});

describe.skipIf(!PG_URL)('@InjectDrizzle() edges (TEST_PG_URL)', () => {
  const sqls: SQL[] = [];

  const pg = () => {
    const sql = new SQL({ url: PG_URL!, max: 3 });

    sqls.push(sql);

    return sql;
  };

  beforeAll(async () => {
    await pg().unsafe(`create table ${TABLE} (id int primary key, item text not null)`);
  });

  afterEach(async () => {
    await pg().unsafe(`truncate ${TABLE}`);
  });

  afterAll(async () => {
    await pg().unsafe(`drop table if exists ${TABLE}`);
    await Promise.all(sqls.map((sql) => sql.close()));
  });

  test('db.query.* and $count() run in the transaction', async () => {
    const app = await boot(
      [DrizzleModule.forRoot({ drizzle: pgDrizzle, connection: PG_URL!, ...pgSchema })],
      Orders,
    );
    const svc = app.get(Orders);
    const host = app.get(getTransactionHostToken<Pg>());

    await host
      .withTransaction(async () => {
        await svc.db.insert(orders).values({ id: 1, item: 'uncommitted' });
        expect(await svc.db.$count(orders)).toBe(1);
        expect(await svc.db.query.orders.findMany()).toEqual([{ id: 1, item: 'uncommitted' }]);
        throw new Error('rolled back');
      })
      .catch(() => {});
    expect(await svc.db.$count(orders)).toBe(0);
    expect(await svc.db.query.orders.findMany()).toEqual([]);
  });

  test('an override wrapped with transactionAware() follows; a bare one does not', async () => {
    const imports = () => [DrizzleModule.forRoot({ connection: unreachable })];
    const wrapped = (
      await boot(
        imports(),
        Orders,
        undefined,
        transactionAware(pgDrizzle({ client: pg(), ...pgSchema })),
      )
    ).get(Orders);

    await expect(wrapped.place(1, true)).rejects.toThrow('declined');
    expect(await wrapped.ids()).toEqual([]);
    const bare = (
      await boot(imports(), Orders, undefined, pgDrizzle({ client: pg(), ...pgSchema }))
    ).get(Orders);

    await expect(bare.place(2, true)).rejects.toThrow('declined');
    expect(await bare.ids()).toEqual([2]); // ran outside the transaction
  });
});
