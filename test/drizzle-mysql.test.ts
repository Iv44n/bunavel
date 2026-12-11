import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { SQL } from 'bun';
import { Bunavel, Module, type Application, type Class } from 'bunavel';
import {
  DrizzleModule,
  DrizzleTransactionHost,
  InjectDrizzle,
  InjectTransactionHost,
  Transactional,
  getConnectionManagerToken,
  getDrizzleToken,
} from 'bunavel/drizzle';
import { Outbox, OutboxModule, OutboxTransactionRequiredError } from 'bunavel/outbox';
import { SqlModule } from 'bunavel/sql';
import { int, mysqlTable, varchar } from 'drizzle-orm/mysql-core';
import { DRIZZLE_V1 } from './fixtures/drizzle-version';

/*
 * Drizzle's Bun.sql MySQL driver exists only in drizzle-orm v1, so this suite runs in the v1
 * run (TEST_DRIZZLE_V1=1, test/fixtures/drizzle-v1.ts) against a real MySQL:
 *   TEST_MYSQL_URL=mysql://root:pw@127.0.0.1:3306/test?sslmode=require
 */
const MYSQL_URL = process.env.TEST_MYSQL_URL;

if (process.env.TEST_REQUIRE_SERVICES && DRIZZLE_V1 && !MYSQL_URL)
  throw new Error('TEST_MYSQL_URL is required when TEST_REQUIRE_SERVICES is set');

const run = Bun.randomUUIDv7().replaceAll('-', '').slice(-10);
const TABLE = `dz_orders_${run}`;
const orders = mysqlTable(TABLE, {
  id: int('id').primaryKey(),
  item: varchar('item', { length: 64 }).notNull(),
});

type Db = { select(): { from(t: typeof orders): Promise<Array<{ id: number; item: string }>> } } & {
  insert(t: typeof orders): { values(v: { id: number; item: string }): Promise<unknown> };
  transaction<T>(fn: (tx: Db) => Promise<T>): Promise<T>;
};
const quiet = { debug() {}, warn() {}, error() {} };
const apps: Application[] = [];

async function boot(imports: unknown[], providers: Class[] = []): Promise<Application> {
  @Module({ imports: imports as Class[], providers })
  class AppModule {}
  const app = await Bunavel.create(AppModule);

  apps.push(app);
  await app.init();

  return app;
}

class Orders {
  @InjectDrizzle() readonly db!: Db;
  @InjectTransactionHost() readonly host!: DrizzleTransactionHost<Db>;

  add(id: number) {
    return this.host.tx.insert(orders).values({ id, item: `item ${id}` });
  }

  @Transactional()
  async place(id: number, fail = false) {
    await this.add(id);
    await this.add(id + 100); // joins through host.tx

    if (fail) throw new Error('declined');
  }

  async ids() {
    return (await this.db.select().from(orders)).map((r) => r.id).toSorted((a, b) => a - b);
  }
}

describe.skipIf(!DRIZZLE_V1 || !MYSQL_URL)('DrizzleModule on MySQL (drizzle-orm v1)', () => {
  beforeAll(async () => {
    const admin = new SQL(MYSQL_URL!);

    await admin.unsafe(`create table ${TABLE} (id int primary key, item varchar(64) not null)`);
    await admin.close();
  });

  afterEach(async () => {
    while (apps.length) await apps.pop()!.close();

    const admin = new SQL(MYSQL_URL!);

    await admin.unsafe(`delete from ${TABLE}`);
    await admin.close();
  });

  afterAll(async () => {
    const admin = new SQL(MYSQL_URL!);

    await admin.unsafe(`drop table if exists ${TABLE}`);
    await admin.close();
  });

  test('connection picks the bun-sql/mysql driver, queries and closes its pool', async () => {
    const app = await boot([DrizzleModule.forRoot({ connection: MYSQL_URL! })]);
    const db = app.get(getDrizzleToken<Db>());

    await db.insert(orders).values({ id: 1, item: 'book' });
    expect(await db.select().from(orders)).toEqual([{ id: 1, item: 'book' }]);
    const manager = app.get(getConnectionManagerToken());

    expect(manager.owned).toBe(true);
    await app.close();
    apps.length = 0;
    await expect((manager.client as SQL)`select 1`).rejects.toThrow();
  });

  test('@Transactional propagates and rolls back; nested savepoints roll back alone', async () => {
    const app = await boot(
      [SqlModule.forRoot({ url: MYSQL_URL!, max: 3 }), DrizzleModule.forRoot({ sql: 'default' })],
      [Orders],
    );
    const svc = app.get(Orders);

    await svc.place(1);
    await expect(svc.place(2, true)).rejects.toThrow('declined');
    await svc.host.withTransaction(async () => {
      await svc.add(3);
      await svc.host
        .withTransaction({ propagation: 'nested' }, async () => {
          await svc.add(4);
          throw new Error('inner');
        })
        .catch(() => {});
    });
    expect(await svc.ids()).toEqual([1, 3, 101]);
  });

  test("Outbox.add refuses the driver's transaction (a reserved connection), clearly", async () => {
    const app = await boot(
      [
        SqlModule.forRoot({ url: MYSQL_URL!, max: 3 }),
        DrizzleModule.forRoot({ sql: 'default' }),
        OutboxModule.forRoot({
          table: `dz_ob_${run}`,
          inboxTable: `dz_ib_${run}`,
          logger: quiet,
          relay: { enabled: false },
        }),
      ],
      [Orders],
    );
    const outbox = app.get(Outbox);
    const error = await app
      .get(Orders)
      .db.transaction((tx) => outbox.add(tx, { topic: 't', payload: 1 }))
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(OutboxTransactionRequiredError);
    expect((error as Error).message).toMatch(/reserved connection/);
    const sql = app.get(SqlModule.token());

    for (const t of [`dz_ob_${run}`, `dz_ob_${run}_keys`, `dz_ib_${run}`])
      await sql.unsafe(`drop table if exists ${t}`);
  });
});
