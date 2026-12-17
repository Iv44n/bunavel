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
import { HealthCheckService, HealthModule, drizzleCheck } from 'bunavel/health';
import { Outbox, OutboxModule, OutboxTransactionRequiredError } from 'bunavel/outbox';
import { SqlModule } from 'bunavel/sql';
import type { BunMySqlDatabase } from 'drizzle-orm/bun-sql/mysql';
import { int, mysqlTable, varchar } from 'drizzle-orm/mysql-core';
import { DRIZZLE_V1 } from './fixtures/drizzle-version';

/*
 * Drizzle's Bun.sql MySQL driver (drizzle-orm/bun-sql/mysql) exists only in drizzle-orm v1, so
 * these suites skip in the 0.45 run (TEST_DRIZZLE_V0=1, test/fixtures/drizzle-v0.ts). Against
 * real servers (each suite runs when its URL is set):
 *   TEST_MYSQL_URL=mysql://root:pw@127.0.0.1:3306/test?sslmode=require
 *   TEST_MARIADB_URL=mariadb://root:pw@127.0.0.1:3307/test
 */
const TARGETS = [
  ['MySQL', process.env.TEST_MYSQL_URL],
  ['MariaDB', process.env.TEST_MARIADB_URL],
] as const;

for (const [label, url] of TARGETS)
  if (process.env.TEST_REQUIRE_SERVICES && DRIZZLE_V1 && !url)
    throw new Error(
      `TEST_${label.toUpperCase()}_URL is required when TEST_REQUIRE_SERVICES is set`,
    );

const run = Bun.randomUUIDv7().replaceAll('-', '').slice(-10);
const TABLE = `dz_orders_${run}`;
const orders = mysqlTable(TABLE, {
  id: int('id').primaryKey(),
  item: varchar('item', { length: 64 }).notNull(),
});

type Db = BunMySqlDatabase;
const quiet = { debug() {}, warn() {}, error() {}, log() {} };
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

for (const [label, url] of TARGETS)
  describe.skipIf(!DRIZZLE_V1 || !url)(`DrizzleModule on ${label} (drizzle-orm v1)`, () => {
    const URL = url!;
    const shared = () => [
      SqlModule.forRoot({ url: URL, max: 3 }),
      DrizzleModule.forRoot({ sql: 'default' }),
    ];

    async function admin(query: string) {
      const sql = new SQL({ url: URL, max: 1 });

      try {
        await sql.unsafe(query);
      } finally {
        await sql.close();
      }
    }

    beforeAll(() => admin(`create table ${TABLE} (id int primary key, item varchar(64) not null)`));

    afterEach(async () => {
      while (apps.length) await apps.pop()!.close();

      await admin(`delete from ${TABLE}`);
    });

    afterAll(() => admin(`drop table if exists ${TABLE}`));

    test('connection picks the bun-sql/mysql driver, queries and closes its pool', async () => {
      const app = await boot([DrizzleModule.forRoot({ connection: URL })]);
      const db = app.get(getDrizzleToken<Db>());

      await db.insert(orders).values({ id: 1, item: 'book' });
      expect(await db.select().from(orders)).toEqual([{ id: 1, item: 'book' }]);
      const manager = app.get(getConnectionManagerToken());

      expect(manager.owned).toBe(true);
      await app.close();
      apps.length = 0;
      await expect((manager.client as SQL)`select 1`).rejects.toThrow();
    });

    test('a borrowed Bun.sql client gets the mysql driver and stays open', async () => {
      const client = new SQL({ url: URL, max: 2 });
      const app = await boot([DrizzleModule.forRoot({ client })]);
      const db = app.get(getDrizzleToken<Db>());

      await db.insert(orders).values({ id: 7, item: 'pen' });
      expect(app.get(getConnectionManagerToken()).owned).toBe(false);
      await app.close();
      apps.length = 0;
      expect(await client`select count(*) as n from ${client(TABLE)}`).toEqual([{ n: 1 }]);
      await client.close();
    });

    test('@Transactional propagates and rolls back; nested savepoints roll back alone', async () => {
      const app = await boot(shared(), [Orders]);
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

    test('requiresNew commits on its own connection; afterCommit waits for the commit', async () => {
      const app = await boot(shared(), [Orders]);
      const svc = app.get(Orders);
      const committed: number[] = [];

      await svc.host
        .withTransaction(async () => {
          await svc.add(1);
          await svc.host.afterCommit(() => committed.push(1));
          await svc.host.withTransaction({ propagation: 'requiresNew' }, async () => {
            await svc.add(2);
            await svc.host.afterCommit(() => committed.push(2));
          });
          // Outside the transaction: the pool, which doesn't see the uncommitted row 1.
          expect(await svc.host.withoutTransaction(() => svc.ids())).toEqual([2]);
          throw new Error('rollback');
        })
        .catch(() => {});
      expect(await svc.ids()).toEqual([2]);
      expect(committed).toEqual([2]);
    });

    test('transaction config reaches START TRANSACTION; host.sql is the reserved connection', async () => {
      const app = await boot(shared(), [Orders]);
      const svc = app.get(Orders);

      const config = { isolationLevel: 'repeatable read', accessMode: 'read only' } as const;
      const readOnly = svc.host.withTransaction({ config }, () => svc.add(1));

      await expect(readOnly).rejects.toThrow();
      await svc.host.withTransaction(async () => {
        await svc.add(2);
        // The same connection: it sees the row the transaction inserted.
        expect(await svc.host.sql`select id from ${svc.host.sql(TABLE)}`).toEqual([{ id: 2 }]);
      });
      expect(await svc.ids()).toEqual([2]);
    });

    test('drizzleCheck() pings it', async () => {
      const app = await boot([
        DrizzleModule.forRoot({ connection: URL }),
        HealthModule.forRoot({ cacheTtl: 0, logger: quiet }),
      ]);

      expect((await app.get(HealthCheckService).check([drizzleCheck()])).status).toBe('ok');
    });

    test("Outbox.add refuses the driver's transaction (a reserved connection), clearly", async () => {
      const app = await boot(
        [
          ...shared(),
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

      for (const t of [
        `dz_ob_${run}`,
        `dz_ob_${run}_keys`,
        `dz_ib_${run}`,
        `dz_ob_${run}_migrations`,
      ])
        await sql.unsafe(`drop table if exists ${t}`);
    });
  });
