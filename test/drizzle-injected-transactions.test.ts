import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { SQL } from 'bun';
import { Bunavel, Module, type Application, type Class } from 'bunavel';
import {
  DrizzleModule,
  DrizzleTransactionHost,
  InjectDrizzle,
  InjectTransactionHost,
  Transactional,
  bunSqlOf,
} from 'bunavel/drizzle';
import { sql as raw } from 'drizzle-orm';
import { drizzle as pgDrizzle } from 'drizzle-orm/bun-sql';
import type { BunSQLDatabase } from 'drizzle-orm/bun-sql/postgres';
import { drizzle as sqliteDrizzle, type SQLiteBunDatabase } from 'drizzle-orm/bun-sqlite';
import { integer, pgTable, text } from 'drizzle-orm/pg-core';
import { integer as int, sqliteTable, text as txt } from 'drizzle-orm/sqlite-core';

/*
 * The database @InjectDrizzle() injects follows @Transactional() and the host's transactions.
 * bun:sqlite runs without services; Postgres needs TEST_PG_URL.
 */
const PG_URL = process.env.TEST_PG_URL;

if (process.env.TEST_REQUIRE_SERVICES && !PG_URL)
  throw new Error('TEST_PG_URL is required when TEST_REQUIRE_SERVICES is set');

const TABLE = `dz_injected_${Bun.randomUUIDv7().replaceAll('-', '').slice(-10)}`;
const orders = pgTable(TABLE, { id: integer('id').primaryKey(), item: text('item').notNull() });
const lite = sqliteTable('t', { id: int('id').primaryKey(), item: txt('item').notNull() });

type Pg = BunSQLDatabase;
type Lite = SQLiteBunDatabase;
type Rollback = { rollback(): never };
const clientOf = (db: object) => (db as { $client?: unknown }).$client;

/** Uses only the injected databases (the hosts are for the assertions). */
class Orders {
  @InjectDrizzle() readonly db!: Pg;
  @InjectDrizzle('audit') readonly audit!: Pg;
  @InjectTransactionHost() readonly host!: DrizzleTransactionHost<Pg>;

  add(id: number, db: Pg = this.db) {
    return db.insert(orders).values({ id, item: `item ${id}` });
  }

  @Transactional()
  async place(id: number, fail = false) {
    await this.add(id);
    await this.db
      .update(orders)
      .set({ item: `placed ${id}` })
      .where(raw`id = ${id}`);

    if (fail) throw new Error('payment declined');
  }

  @Transactional({ propagation: 'nested' })
  async savepoint(id: number, fail: boolean) {
    await this.add(id);

    if (fail) (this.db as unknown as Rollback).rollback(); // the savepoint's own rollback()
  }

  @Transactional({ propagation: 'requiresNew' })
  async own(id: number) {
    await this.add(id);
  }

  @Transactional()
  async outer(gate?: Promise<void>, reached?: () => void) {
    await this.add(1);
    await this.savepoint(2, true).catch(() => {});
    await this.savepoint(3, false);
    await this.own(4);
    reached?.();
    await gate;
    throw new Error('outer rolled back');
  }

  @Transactional({ connection: 'audit' })
  async audited(id: number) {
    await this.add(id, this.audit);
  }

  async ids(db: Pg = this.db) {
    return (await db.select({ id: orders.id }).from(orders).orderBy(orders.id)).map((r) => r.id);
  }
}

const apps: Application[] = [];

async function boot<T>(imports: unknown[], service: Class<T>): Promise<T> {
  @Module({ imports: imports as Class[], providers: [service] })
  class AppModule {}
  const app = await Bunavel.create(AppModule);

  apps.push(app);
  await app.init();

  return app.get(service);
}

afterEach(async () => {
  while (apps.length) await apps.pop()!.close();
});

// bun:sqlite has one connection, and the host's transaction on it is the database itself
// (BEGIN/COMMIT around the awaited callback): these guard that nothing changes there.
describe('@InjectDrizzle() database in transactions (bun:sqlite)', () => {
  class Notes {
    @InjectDrizzle() readonly db!: Lite;
    @InjectTransactionHost() readonly host!: DrizzleTransactionHost<Lite>;

    @Transactional()
    async write(id: number, fail = false) {
      await this.db.insert(lite).values({ id, item: 'x' });

      if (fail) throw new Error('failed');
    }

    @Transactional()
    async nested() {
      await this.db.insert(lite).values({ id: 1, item: 'outer' });
      await this.host
        .withTransaction({ propagation: 'nested' }, () => this.write(2, true))
        .catch(() => {});
    }
  }

  async function setup() {
    const client = new Database(':memory:');

    client.run('create table t (id integer primary key, item text not null)');
    const svc = await boot([DrizzleModule.forRoot({ drizzle: sqliteDrizzle, client })], Notes);
    const ids = () => svc.db.all<{ id: number }>(raw`select id from t order by id`);

    return { svc, ids };
  }

  test('commits and rolls back with @Transactional(), savepoints too', async () => {
    const { svc, ids } = await setup();

    await svc.write(1);
    await expect(svc.write(2, true)).rejects.toThrow('failed');
    await svc.db.delete(lite);
    await svc.nested();
    expect(ids()).toEqual([{ id: 1 }]);
    await svc.host.withTransaction(async () => {
      expect(clientOf(svc.db)).toBeInstanceOf(Database);
      expect(clientOf(svc.db)).toBe(clientOf(svc.host.db));
    });
  });

  test('db.transaction() stays synchronous on bun:sqlite', async () => {
    const { svc, ids } = await setup();

    expect(svc.db.transaction(() => 'sync')).toBe('sync');
    expect(() => svc.db.transaction((async () => {}) as never)).toThrow(/synchronous/);
    await svc.host.withTransaction(async () => {
      svc.db.transaction((tx) => void tx.insert(lite).values({ id: 1, item: 'sp' }).run());
    });
    expect(ids()).toEqual([{ id: 1 }]);
  });
});

describe.skipIf(!PG_URL)('@InjectDrizzle() database in transactions (TEST_PG_URL)', () => {
  const pg = () => new SQL({ url: PG_URL!, max: 5 });
  const modules = () => [
    DrizzleModule.forRoot({ drizzle: pgDrizzle, connection: PG_URL! }),
    DrizzleModule.forRoot({ name: 'audit', drizzle: pgDrizzle, connection: PG_URL! }),
  ];

  beforeAll(async () => {
    const admin = pg();

    await admin.unsafe(`create table ${TABLE} (id int primary key, item text not null)`);
    await admin.close();
  });

  afterEach(async () => {
    const admin = pg();

    await admin.unsafe(`truncate ${TABLE}`);
    await admin.close();
  });

  afterAll(async () => {
    const admin = pg();

    await admin.unsafe(`drop table if exists ${TABLE}`);
    await admin.close();
  });

  test('commits and rolls back with @Transactional(); savepoints; requiresNew', async () => {
    const svc = await boot(modules(), Orders);

    await svc.place(1);
    await expect(svc.place(2, true)).rejects.toThrow('payment declined');
    expect(await svc.db.select().from(orders)).toEqual([{ id: 1, item: 'placed 1' }]);
    await svc.db.delete(orders);
    await expect(svc.outer()).rejects.toThrow('outer rolled back');
    expect(await svc.ids()).toEqual([4]);
  });

  test('concurrent calls each use their own transaction, or none', async () => {
    const svc = await boot(modules(), Orders);
    let open!: () => void;
    const gate = new Promise<void>((resolve) => (open = resolve));
    let reached!: () => void;
    // Waits for outer() to reach the gate, own(4) committed, rather than for a fixed time.
    const atGate = new Promise<void>((resolve) => (reached = resolve));
    const outer = svc.outer(gate, reached).catch((e: Error) => e.message);

    await atGate;
    expect(await svc.ids()).toEqual([4]);
    await svc.host.withTransaction(async () => {
      await svc.add(10);
      expect(await svc.ids()).toEqual([4, 10]);
    });
    open();
    expect(await outer).toBe('outer rolled back');
    const results = await Promise.allSettled([svc.place(5), svc.place(6, true), svc.place(7)]);

    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'rejected', 'fulfilled']);
    expect(await svc.ids()).toEqual([4, 5, 7, 10]);
  });

  test('two named databases each follow only their own transaction', async () => {
    const svc = await boot(modules(), Orders);

    await svc.host
      .withTransaction(async () => {
        await svc.add(1);
        expect(await svc.ids(svc.audit)).toEqual([]);
        await svc.audited(2);
        expect(await svc.ids()).toEqual([1, 2]);
        throw new Error('main rolled back');
      })
      .catch(() => {});
    expect(await svc.ids(svc.audit)).toEqual([2]);
  });

  test('host.tx, db.transaction() and the database-only members', async () => {
    const svc = await boot(modules(), Orders);
    const txid = async (db: Pg) =>
      (await db.execute<{ id: string }>(raw`select txid_current()::text as id`))[0]!.id;

    await svc.db
      .transaction(async (tx) => {
        expect(tx).toBe(svc.host.tx as never);
        await svc.add(1); // the injected database follows the callback's transaction
        throw new Error('rolled back');
      })
      .catch(() => {});
    expect(await svc.ids()).toEqual([]);
    await svc.host.withTransaction(async () => {
      await svc.host.tx.insert(orders).values({ id: 2, item: 'by host' });
      expect(await svc.ids()).toEqual([2]);
      expect(await txid(svc.db)).toBe(await txid(svc.host.tx as Pg));
      expect(bunSqlOf(svc.db)).toBe(svc.host.sql);
      expect(clientOf(svc.host.db)).toBeInstanceOf(SQL);
      expect(clientOf(svc.db)).toBe(clientOf(svc.host.db)); // the pool, not the transaction
      await svc.db
        .transaction(async () => {
          await svc.add(3);
          throw new Error('savepoint only');
        })
        .catch(() => {});
      await expect(
        svc.db.transaction(async () => {}, { isolationLevel: 'serializable' }),
      ).rejects.toThrow(/is a savepoint in the one in progress/);
    });
    expect(await svc.ids()).toEqual([2]);
    expect(svc.host.tx).toBe(svc.host.db);
  });
});
