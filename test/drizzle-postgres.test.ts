import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { SQL } from 'bun';
import { AsyncLocalStorage } from 'node:async_hooks';
import { Bunavel, Module, type Application, type Class } from 'bunavel';
import {
  DrizzleModule,
  DrizzleTransactionHost,
  InjectDrizzle,
  InjectTransactionHost,
  Transactional,
  TransactionFinishedError,
  bunSqlOf,
  getConnectionManagerToken,
  getDrizzleToken,
} from 'bunavel/drizzle';
import { HealthCheckService, HealthModule, drizzleCheck } from 'bunavel/health';
import { Outbox, OutboxInbox, OutboxModule, OutboxTransactionRequiredError } from 'bunavel/outbox';
import { Sql, SqlModule } from 'bunavel/sql';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/bun-sql';
import type { BunSQLDatabase } from 'drizzle-orm/bun-sql/postgres';
import { integer, pgTable, text } from 'drizzle-orm/pg-core';
import { byId, relational, type Relational } from './fixtures/drizzle-version';

/*
 * Against a real Postgres:
 *   TEST_PG_URL=postgres://postgres@127.0.0.1:5432/test
 */
const PG_URL = process.env.TEST_PG_URL;

if (process.env.TEST_REQUIRE_SERVICES && !PG_URL)
  throw new Error('TEST_PG_URL is required when TEST_REQUIRE_SERVICES is set');

const run = Bun.randomUUIDv7().replaceAll('-', '').slice(-10);
const TABLE = `dz_orders_${run}`;
const OUTBOX = `dz_ob_${run}`;
const INBOX = `dz_ib_${run}`;
const orders = pgTable(TABLE, {
  id: integer('id').primaryKey(),
  item: text('item').notNull(),
});
const schema = { orders };

type Db = BunSQLDatabase<Relational<typeof schema>>;
const rel = await relational(schema);

const quiet = { debug() {}, warn() {}, error() {}, log() {} };
const apps: Application[] = [];
const clients: SQL[] = [];

async function boot(imports: unknown[], providers: Class[] = []): Promise<Application> {
  @Module({ imports: imports as Class[], providers })
  class AppModule {}
  const app = await Bunavel.create(AppModule);

  apps.push(app);
  await app.init();

  return app;
}

function pg(): SQL {
  const sql = new SQL({ url: PG_URL!, max: 5 });

  clients.push(sql);

  return sql;
}

const outboxOptions = {
  table: OUTBOX,
  inboxTable: INBOX,
  logger: quiet,
  relay: { enabled: false },
};

class Orders {
  @InjectDrizzle() readonly db!: Db;
  @InjectTransactionHost() readonly host!: DrizzleTransactionHost<Db>;

  add(id: number, item = `item ${id}`) {
    return this.host.tx.insert(orders).values({ id, item });
  }

  @Transactional()
  async place(id: number, fail = false) {
    await this.add(id);
    await this.reserve(id); // another method: joins through host.tx

    if (fail) throw new Error('payment declined');
  }

  async reserve(id: number) {
    await this.host.tx
      .update(orders)
      .set({ item: `reserved ${id}` })
      .where(eq(orders.id, id));
  }

  @Transactional({ propagation: 'requiresNew' })
  async audit(id: number) {
    await this.add(id, 'audit');
  }

  @Transactional()
  async placeWithAudit(id: number) {
    await this.add(id);
    await this.audit(id + 1000); // its own transaction: commits even if this one rolls back
    throw new Error('rolled back');
  }

  rows() {
    return this.db.select().from(orders).orderBy(orders.id);
  }
}

describe.skipIf(!PG_URL)('DrizzleModule on Postgres (TEST_PG_URL)', () => {
  beforeAll(async () => {
    const admin = new SQL(PG_URL!);

    await admin.unsafe(`create table "${TABLE}" (id integer primary key, item text not null)`);
    await admin.close();
  });

  afterEach(async () => {
    while (apps.length) await apps.pop()!.close();

    while (clients.length) await clients.pop()!.close();

    const admin = new SQL(PG_URL!);

    await admin.unsafe(`truncate "${TABLE}"`);

    for (const t of [OUTBOX, INBOX, `${OUTBOX}_migrations`])
      await admin.unsafe(`drop table if exists "${t}"`);

    await admin.close();
  });

  afterAll(async () => {
    const admin = new SQL(PG_URL!);

    for (const t of [TABLE, OUTBOX, INBOX, `${OUTBOX}_migrations`])
      await admin.unsafe(`drop table if exists "${t}"`);

    await admin.close();
  });

  test('connection: picks the bun-sql driver, types queries and closes the pool it opened', async () => {
    const app = await boot([DrizzleModule.forRoot({ connection: PG_URL!, ...rel })]);
    const db = app.get(getDrizzleToken<Db>());

    await db.insert(orders).values({ id: 1, item: 'book' });
    expect(await byId(db.query.orders, orders.id, 1)).toEqual({ id: 1, item: 'book' });
    const manager = app.get(getConnectionManagerToken());

    expect(manager.owned).toBe(true);
    await app.close();
    apps.length = 0;
    await expect((manager.client as SQL)`select 1`).rejects.toThrow();
  });

  test('a bad URL fails boot', async () => {
    await expect(
      boot([DrizzleModule.forRoot({ connection: 'postgres://nobody@127.0.0.1:1/none' })]),
    ).rejects.toThrow(/could not connect/);
  });

  test("sql: 'default' shares SqlModule's pool and leaves closing to it", async () => {
    const app = await boot([
      SqlModule.forRoot({ url: PG_URL!, max: 3 }),
      SqlModule.forRoot({ name: 'other', url: PG_URL!, max: 1 }),
      DrizzleModule.forRoot({ sql: 'default', ...rel }),
      DrizzleModule.forRoot({ name: 'other', sql: 'other', drizzle, ...rel }),
    ]);

    expect(app.get(getConnectionManagerToken()).client).toBe(app.get(Sql));
    expect(app.get(getConnectionManagerToken('other')).client).toBe(
      app.get(SqlModule.token('other')),
    );
    expect(app.get(getConnectionManagerToken()).owned).toBe(false);
  });

  test('a borrowed client stays open after close', async () => {
    const client = pg();
    const app = await boot([DrizzleModule.forRoot({ client, drizzle, ...rel })]);

    await app.get(getDrizzleToken<Db>()).insert(orders).values({ id: 1, item: 'x' });
    await app.close();
    apps.length = 0;
    expect(await client`select count(*)::int as n from ${client(TABLE)}`).toEqual([{ n: 1 }]);
  });

  test('@Transactional propagates through calls and rolls back together', async () => {
    const app = await boot([DrizzleModule.forRoot({ client: pg(), ...rel })], [Orders]);
    const svc = app.get(Orders);

    await svc.place(1);
    await expect(svc.place(2, true)).rejects.toThrow('payment declined');
    expect(await svc.rows()).toEqual([{ id: 1, item: 'reserved 1' }]);
  });

  test('requiresNew commits on its own; nested savepoints roll back alone', async () => {
    const app = await boot([DrizzleModule.forRoot({ client: pg(), ...rel })], [Orders]);
    const svc = app.get(Orders);

    await expect(svc.placeWithAudit(5)).rejects.toThrow('rolled back');
    expect(await svc.rows()).toEqual([{ id: 1005, item: 'audit' }]);
    await svc.host.withTransaction(async () => {
      await svc.add(7);
      await svc.host
        .withTransaction({ propagation: 'nested' }, async () => {
          await svc.add(8);
          throw new Error('inner');
        })
        .catch(() => {});
    });
    expect((await svc.rows()).map((r) => r.id)).toEqual([7, 1005]);
  });

  test('concurrent transactions each see their own tx', async () => {
    const app = await boot([DrizzleModule.forRoot({ client: pg(), ...rel })], [Orders]);
    const svc = app.get(Orders);
    const results = await Promise.allSettled([svc.place(1), svc.place(2, true), svc.place(3)]);

    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'rejected', 'fulfilled']);
    expect((await svc.rows()).map((r) => r.id)).toEqual([1, 3]);
  });

  test('transaction config reaches Postgres (isolation level)', async () => {
    const app = await boot([DrizzleModule.forRoot({ client: pg(), ...rel })], [Orders]);
    const host = app.get(Orders).host;
    const level = await host.withTransaction(
      { config: { isolationLevel: 'serializable' } },
      async () => (await bunSqlOf(host.tx)`show transaction_isolation`)[0].transaction_isolation,
    );

    expect(level).toBe('serializable');
  });

  test('outbox messages commit and roll back with the Drizzle transaction', async () => {
    const app = await boot(
      [
        SqlModule.forRoot({ url: PG_URL!, max: 3 }),
        DrizzleModule.forRoot({ sql: 'default', ...rel }),
        OutboxModule.forRoot(outboxOptions),
      ],
      [Orders],
    );
    const svc = app.get(Orders);
    const outbox = app.get(Outbox);
    const db = svc.db;

    // Plain db.transaction() with bunSqlOf(tx).
    await db.transaction(async (tx) => {
      await tx.insert(orders).values({ id: 1, item: 'committed' });
      await outbox.add(bunSqlOf(tx), { topic: 'order.placed', key: '1', payload: { id: 1 } });
    });
    await db
      .transaction(async (tx) => {
        await tx.insert(orders).values({ id: 2, item: 'rolled back' });
        await outbox.add(bunSqlOf(tx), { topic: 'order.placed', key: '2', payload: { id: 2 } });
        throw new Error('abort');
      })
      .catch(() => {});

    // Through the host (as a @Transactional method would): host.sql.
    await svc.host.withTransaction(async () => {
      await svc.add(3);
      await outbox.add(svc.host.sql, { topic: 'order.placed', key: '3', payload: { id: 3 } });
    });
    await svc.host
      .withTransaction(async () => {
        await svc.add(4);
        await outbox.add(svc.host.sql, { topic: 'order.placed', key: '4', payload: { id: 4 } });
        throw new Error('abort');
      })
      .catch(() => {});

    // In a savepoint too.
    await db.transaction(async (tx) => {
      await tx.transaction(async (sp) => {
        await outbox.add(bunSqlOf(sp), { topic: 'order.placed', key: '5', payload: { id: 5 } });
      });
    });

    const sql = app.get(Sql);
    const keys = await sql`select message_key as key from ${sql(OUTBOX)} order by message_key`;

    expect(keys.map((r: { key: string }) => r.key)).toEqual(['1', '3', '5']);
    expect((await svc.rows()).map((r) => r.id)).toEqual([1, 3]);
    expect((await outbox.stats()).pending).toBe(3);

    // The pool itself is refused, as with Bun.sql.
    await expect(outbox.add(bunSqlOf(db), { topic: 't', payload: 1 })).rejects.toBeInstanceOf(
      OutboxTransactionRequiredError,
    );
  });

  test('Outbox.add takes a Drizzle transaction directly: commit and rollback', async () => {
    const app = await boot(
      [
        SqlModule.forRoot({ url: PG_URL!, max: 3 }),
        DrizzleModule.forRoot({ sql: 'default', ...rel }),
        OutboxModule.forRoot(outboxOptions),
      ],
      [Orders],
    );
    const svc = app.get(Orders);
    const outbox = app.get(Outbox);
    const db = svc.db;

    await db.transaction(async (tx) => {
      await tx.insert(orders).values({ id: 1, item: 'committed' });
      await outbox.add(tx, { topic: 'order.placed', key: 'a', payload: { id: 1 } });
    });
    await db
      .transaction(async (tx) => {
        await tx.insert(orders).values({ id: 2, item: 'rolled back' });
        await outbox.add(tx, { topic: 'order.placed', key: 'b', payload: { id: 2 } });
        throw new Error('abort');
      })
      .catch(() => {});
    // A savepoint, rolled back alone.
    await db.transaction(async (tx) => {
      await outbox.add(tx, { topic: 'order.placed', key: 'c', payload: {} });
      await tx
        .transaction(async (sp) => {
          await outbox.add(sp, { topic: 'order.placed', key: 'd', payload: {} });
          throw new Error('inner');
        })
        .catch(() => {});
    });
    // host.tx inside @Transactional-style code, committed and rolled back.
    await svc.host.withTransaction(async () => {
      await svc.add(3);
      await outbox.add(svc.host.tx, { topic: 'order.placed', key: 'e', payload: {} });
    });
    await svc.host
      .withTransaction(async () => {
        await svc.add(4);
        await outbox.add(svc.host.tx, { topic: 'order.placed', key: 'f', payload: {} });
        throw new Error('abort');
      })
      .catch(() => {});

    const sql = app.get(Sql);
    const keys = await sql`select message_key as key from ${sql(OUTBOX)} order by message_key`;

    expect(keys.map((r: { key: string }) => r.key)).toEqual(['a', 'c', 'e']);
    expect((await svc.rows()).map((r) => r.id)).toEqual([1, 3]);

    // Outside a transaction: the database (and host.tx, which is it) is refused, clearly.
    await expect(outbox.add(db, { topic: 't', payload: 1 })).rejects.toThrow(
      /pass the transaction, not the database/,
    );
    await expect(outbox.add(svc.host.tx, { topic: 't', payload: 1 })).rejects.toBeInstanceOf(
      OutboxTransactionRequiredError,
    );
    await expect(outbox.add({ transaction() {} }, { topic: 't', payload: 1 })).rejects.toThrow(
      /no Bun.sql handle/,
    );
  });

  test('OutboxInbox.processInTransaction takes a Drizzle transaction, and rolls back with it', async () => {
    const app = await boot(
      [
        SqlModule.forRoot({ url: PG_URL!, max: 3 }),
        DrizzleModule.forRoot({ sql: 'default', ...rel }),
        OutboxModule.forRoot(outboxOptions),
      ],
      [Orders],
    );
    const db = app.get(Orders).db;
    const inbox = app.get(OutboxInbox);
    const first = await db.transaction((tx) =>
      inbox.processInTransaction(tx, 'billing', 'm1', async (same) => {
        expect(same).toBe(tx); // work gets back what was passed
        await same.insert(orders).values({ id: 1, item: 'billed' });

        return 'done';
      }),
    );

    expect(first).toEqual({ duplicate: false, result: 'done' });
    const again = await db.transaction((tx) =>
      inbox.processInTransaction(tx, 'billing', 'm1', async () => 'twice'),
    );

    expect(again).toEqual({ duplicate: true });
    await db
      .transaction((tx) =>
        inbox.processInTransaction(tx, 'billing', 'm2', async () => {
          throw new Error('abort');
        }),
      )
      .catch(() => {});
    expect(await inbox.has('billing', 'm2')).toBe(false); // the record rolled back too
    await expect(
      inbox.processInTransaction(db, 'billing', 'm3', async () => {}),
    ).rejects.toBeInstanceOf(OutboxTransactionRequiredError);
  });

  test('ended transactions: no late join, no lost afterCommit; savepoint hooks', async () => {
    const app = await boot([DrizzleModule.forRoot({ client: pg(), ...rel })], [Orders]);
    const svc = app.get(Orders);
    const host = svc.host;
    let late!: () => Promise<unknown[]>;
    const fired: string[] = [];

    await host.withTransaction(async () => {
      await svc.add(1);
      await host
        .withTransaction({ propagation: 'nested' }, async () => {
          await host.afterCommit(() => void fired.push('rolled-back savepoint'));
          throw new Error('inner');
        })
        .catch(() => {});
      await host.afterCommit(() => void fired.push('outer'));
      // The transaction's context, to run in once it has ended: a timer could fire before COMMIT does.
      const inTransaction = AsyncLocalStorage.snapshot();

      late = () =>
        inTransaction(async () => [
          host.isTransactionActive(),
          // Read in the ended transaction's context: an empty one throws too.
          (() => {
            try {
              return host.sql;
            } catch (error) {
              return error;
            }
          })(),
          await host.afterCommit(() => {}).catch((e: unknown) => e),
        ]);
    });
    expect(fired).toEqual(['outer']);
    const [active, sql, hook] = await late();

    expect(active).toBe(false);
    expect((sql as Error).message).toMatch(/needs a transaction/);
    expect(hook).toBeInstanceOf(TransactionFinishedError);
    await host.withTransaction(async () => {
      await expect(
        host.withTransaction({ config: { isolationLevel: 'serializable' } }, async () => {}),
      ).rejects.toThrow(/joins the one in progress/);
    });
  });

  test('drizzleCheck() is up, and down on a closed pool', async () => {
    const client = pg();
    const app = await boot([
      DrizzleModule.forRoot({ client, drizzle }),
      HealthModule.forRoot({ cacheTtl: 0, details: true, logger: quiet }),
    ]);
    const health = app.get(HealthCheckService);

    expect((await health.check([drizzleCheck()])).status).toBe('ok');
    await client.close();
    expect((await health.check([drizzleCheck({ timeout: 2000 })])).status).toBe('error');
  });
});
