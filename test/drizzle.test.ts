import { afterEach, describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { Bunavel, Module, inject, type Application, type Class } from 'bunavel';
import {
  DrizzleModule,
  DrizzleTransactionHost,
  InjectDrizzle,
  InjectTransactionHost,
  Transactional,
  drizzleInMemory,
  getConnectionManagerToken,
  getDrizzleToken,
  getTransactionHostToken,
  type DrizzleOptionsFactory,
} from 'bunavel/drizzle';
import { HealthCheckService, HealthModule, drizzleCheck } from 'bunavel/health';
import { SqlModule } from 'bunavel/sql';
import { Test } from 'bunavel/testing';
import { drizzle, type SQLiteBunDatabase } from 'drizzle-orm/bun-sqlite';
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { DRIZZLE_V1, byId, relational, type Relational } from './fixtures/drizzle-version';

const users = sqliteTable('users', {
  id: integer('id').primaryKey(),
  name: text('name').notNull(),
});
const schema = { users };

type Db = SQLiteBunDatabase<Relational<typeof schema>>;
const quiet = { debug() {}, warn() {}, error() {}, log() {} };
const rel = await relational(schema);
const DDL = 'create table users (id integer primary key, name text not null)';

const apps: Application[] = [];

afterEach(async () => {
  while (apps.length) await apps.pop()!.close();
});

async function boot(imports: unknown[], providers: Class[] = []): Promise<Application> {
  @Module({ imports: imports as Class[], providers })
  class AppModule {}
  const app = await Bunavel.create(AppModule);

  apps.push(app);
  await app.init();

  return app;
}

/** A bun:sqlite Database with the users table, borrowed by the module. */
function sqlite(): Database {
  const client = new Database(':memory:');

  client.run(DDL);

  return client;
}

class Users {
  @InjectDrizzle() readonly db!: Db;
  @InjectTransactionHost() readonly host!: DrizzleTransactionHost<Db>;

  add(id: number, name: string) {
    return this.host.tx.insert(users).values({ id, name });
  }

  @Transactional()
  async addTwo(fail = false) {
    await this.add(1, 'ada');
    await Bun.sleep(1); // past the first await: still in the transaction
    await this.add(2, 'grace');

    if (fail) throw new Error('boom');
  }

  @Transactional({ propagation: 'nested' })
  async addNested(id: number, fail: boolean) {
    await this.add(id, `n${id}`);

    if (fail) throw new Error('nested boom');
  }

  @Transactional()
  async outer() {
    await this.add(10, 'outer');
    await this.addNested(11, true).catch(() => {}); // savepoint rolled back alone
    await this.addNested(12, false);
  }

  async count() {
    return (await this.db.select().from(users)).length;
  }
}

describe('DrizzleModule (bun:sqlite)', () => {
  test('injects a typed database by token and by @InjectDrizzle()', async () => {
    const client = sqlite();
    const app = await boot([DrizzleModule.forRoot({ drizzle, client, ...rel })], [Users]);
    const db = app.get(getDrizzleToken<Db>());

    await db.insert(users).values({ id: 1, name: 'ada' });
    const row = await byId(db.query.users, users.id, 1);

    expect(row).toEqual({ id: 1, name: 'ada' });
    expect(app.get(Users).db).toBe(db);
    expect(app.get(Users).host).toBe(app.get(getTransactionHostToken<Db>()));
    client.close();
  });

  test('picks the bun-sqlite driver for a Database when drizzle is not given', async () => {
    const client = sqlite();
    const app = await boot([DrizzleModule.forRoot({ client, ...rel })]);
    const db = app.get(getDrizzleToken<Db>());

    await db.insert(users).values({ id: 1, name: 'ada' });
    expect(await db.select().from(users)).toEqual([{ id: 1, name: 'ada' }]);
    client.close();
  });

  test('named databases are separate', async () => {
    const a = sqlite();
    const b = sqlite();
    const app = await boot([
      DrizzleModule.forRoot({ drizzle, client: a, ...rel }),
      DrizzleModule.forRoot({ name: 'other', drizzle, client: b, ...rel }),
    ]);
    const main = app.get(getDrizzleToken<Db>());
    const other = app.get(getDrizzleToken<Db>('other'));

    expect(main).not.toBe(other);
    await other.insert(users).values({ id: 1, name: 'only in other' });
    expect(await main.select().from(users)).toEqual([]);
    expect(await other.select().from(users)).toHaveLength(1);
    expect(app.get(getTransactionHostToken('other')).name).toBe('other');
    a.close();
    b.close();
  });

  test('closes a client it opened, never a borrowed one', async () => {
    const borrowed = sqlite();
    const app = await boot([
      DrizzleModule.forRoot({ drizzle, client: borrowed }),
      DrizzleModule.forRoot({ name: 'owned', drizzle, connection: ':memory:' }),
    ]);
    const owned = app.get(getConnectionManagerToken('owned'));

    expect(owned.owned).toBe(true);
    expect(app.get(getConnectionManagerToken()).owned).toBe(false);
    const ownedClient = owned.client as Database;

    await app.close();
    apps.length = 0;
    expect(() => borrowed.query('select 1').get()).not.toThrow();
    expect(() => ownedClient.query('select 1').get()).toThrow();
    borrowed.close();
  });

  test('autoCloseConnection closes a client it was given', async () => {
    const client = sqlite();
    const app = await boot([DrizzleModule.forRoot({ drizzle, client, autoCloseConnection: true })]);

    await app.close();
    apps.length = 0;
    expect(() => client.query('select 1').get()).toThrow();
  });

  test.skipIf(DRIZZLE_V1)(
    'a Bun.sql SQLite connection needs drizzle-orm v1, and says so',
    async () => {
      // drizzle-orm 0.x has no Bun.sql SQLite driver: the default picks it and explains.
      await expect(
        boot([
          SqlModule.forRoot({ adapter: 'sqlite', filename: ':memory:' }),
          DrizzleModule.forRoot({ sql: 'default' }),
        ]),
      ).rejects.toThrow(/needs drizzle-orm v1/);
    },
  );

  test.skipIf(!DRIZZLE_V1)('v1: shares a Bun.sql SQLite connection from SqlModule', async () => {
    const app = await boot(
      [
        // Drizzle's v1 driver refuses a Bun.sql SQLite client without safeIntegers.
        SqlModule.forRoot({ adapter: 'sqlite', filename: ':memory:', safeIntegers: true }),
        DrizzleModule.forRoot({ sql: 'default', ...rel }),
      ],
      [Users],
    );
    const sql = app.get(SqlModule.token());

    await sql.unsafe(DDL);
    const svc = app.get(Users);

    await expect(svc.addTwo(true)).rejects.toThrow('boom');
    await svc.addTwo();
    expect(await svc.count()).toBe(2);
    expect(app.get(getConnectionManagerToken()).client).toBe(sql);
    expect(app.get(getConnectionManagerToken()).owned).toBe(false);
  });

  test('refuses bad options where forRoot() is called', () => {
    expect(() => DrizzleModule.forRoot({ drizzle })).toThrow(/exactly one of/);
    expect(() => DrizzleModule.forRoot({ connection: ':memory:', client: sqlite() })).toThrow(
      /connection and client/,
    );
    expect(() => DrizzleModule.forRoot({ sql: true, autoCloseConnection: true })).toThrow(
      /SqlModule closes/,
    );
    expect(() => DrizzleModule.forRoot({ connection: ':memory:', shema: schema } as never)).toThrow(
      /unknown option shema/,
    );
  });

  test('forRootAsync: useFactory, useClass and useExisting', async () => {
    const a = sqlite();
    const b = sqlite();
    const c = sqlite();

    class Options implements DrizzleOptionsFactory {
      createDrizzleOptions() {
        return { drizzle, client: b, ...rel };
      }
    }
    class Existing implements DrizzleOptionsFactory {
      createDrizzleOptions() {
        return { drizzle, client: c, ...rel };
      }
    }
    @Module({ providers: [Existing], exports: [Existing] })
    class ExistingModule {}
    const app = await boot([
      DrizzleModule.forRootAsync({
        useFactory: async () => ({ drizzle, client: a, ...rel }),
      }),
      DrizzleModule.forRootAsync({ name: 'byClass', useClass: Options }),
      DrizzleModule.forRootAsync({
        name: 'byExisting',
        imports: [ExistingModule],
        useExisting: Existing,
      }),
    ]);

    expect(app.get(getConnectionManagerToken()).client).toBe(a);
    expect(app.get(getConnectionManagerToken('byClass')).client).toBe(b);
    expect(app.get(getConnectionManagerToken('byExisting')).client).toBe(c);
    expect(() => DrizzleModule.forRootAsync({ useClass: Options, useExisting: Existing })).toThrow(
      /exactly one of useFactory/,
    );

    for (const x of [a, b, c]) x.close();
  });
});

describe('transactions (bun:sqlite)', () => {
  async function setup() {
    const client = sqlite();
    const app = await boot([DrizzleModule.forRoot({ drizzle, client, ...rel })], [Users]);

    return { app, users: app.get(Users), client };
  }

  test('@Transactional commits across awaits', async () => {
    const { users: svc } = await setup();

    await svc.addTwo();
    expect(await svc.count()).toBe(2);
  });

  test('@Transactional rolls back a throw after an await', async () => {
    const { users: svc } = await setup();

    await expect(svc.addTwo(true)).rejects.toThrow('boom');
    expect(await svc.count()).toBe(0);
  });

  test('nested propagation rolls back only the savepoint', async () => {
    const { users: svc } = await setup();

    await svc.outer();
    const rows = await svc.db.select().from(users).orderBy(users.id);

    expect(rows.map((r) => r.id)).toEqual([10, 12]);
  });

  test('host.tx is the database outside a transaction and inside withoutTransaction', async () => {
    const { users: svc } = await setup();

    expect(svc.host.tx).toBe(svc.host.db);
    expect(svc.host.isTransactionActive()).toBe(false);
    await svc.host.withTransaction(async () => {
      expect(svc.host.isTransactionActive()).toBe(true);
      svc.host.withoutTransaction(() => expect(svc.host.isTransactionActive()).toBe(false));
    });
  });

  test('concurrent transactions take turns on the one connection', async () => {
    const { users: svc } = await setup();
    const order: string[] = [];

    await Promise.all([
      svc.host.withTransaction(async () => {
        order.push('a:start');
        await svc.add(1, 'a');
        await Bun.sleep(5);
        order.push('a:end');
      }),
      svc.host.withTransaction(async () => {
        order.push('b:start');
        await svc.add(2, 'b');
        order.push('b:end');
      }),
    ]);
    expect(order).toEqual(['a:start', 'a:end', 'b:start', 'b:end']);
    expect(await svc.count()).toBe(2);
  });

  test('afterCommit runs after commit, not after a rollback', async () => {
    const { users: svc } = await setup();
    const seen: string[] = [];

    await svc.host.withTransaction(async () => {
      await svc.host.afterCommit(() => void seen.push('committed'));
      expect(seen).toEqual([]);
    });
    await svc.host
      .withTransaction(async () => {
        await svc.host.afterCommit(() => void seen.push('rolled back'));
        throw new Error('no');
      })
      .catch(() => {});
    expect(seen).toEqual(['committed']);
  });

  test('requiresNew inside a SQLite transaction is refused', async () => {
    const { users: svc } = await setup();

    await expect(
      svc.host.withTransaction(() =>
        svc.host.withTransaction({ propagation: 'requiresNew' }, async () => {}),
      ),
    ).rejects.toThrow(/requiresNew/);
  });

  test('host.sql needs a transaction on Bun.sql', async () => {
    const { users: svc } = await setup();

    expect(() => svc.host.sql).toThrow(/needs a transaction/);
    await svc.host.withTransaction(async () => {
      expect(() => svc.host.sql).toThrow(/not a Drizzle database or transaction on Bun.sql/);
    });
  });

  test('db.transaction(async ...) on bun:sqlite throws before running; sync callbacks work', async () => {
    const { users: svc } = await setup();
    let ran = false;

    expect(() =>
      svc.db.transaction((async () => {
        ran = true;
      }) as never),
    ).toThrow(/synchronous/);
    expect(ran).toBe(false);
    svc.db.transaction((tx) => {
      tx.insert(users).values({ id: 1, name: 'sync' }).run();
    });
    expect(await svc.count()).toBe(1);
  });

  test('@Transactional on an instance built outside DI rejects clearly', async () => {
    class Plain {
      @Transactional()
      async work() {}
    }
    await expect(new Plain().work()).rejects.toThrow(/built by DI/);
  });
});

describe('testing and health (bun:sqlite)', () => {
  test('drizzleInMemory() replaces the database in a testing module and closes with it', async () => {
    class Repo {
      private readonly db = inject(getDrizzleToken<Db>());
      async count() {
        return (await this.db.select().from(users)).length;
      }
    }
    @Module({
      imports: [DrizzleModule.forRoot({ connection: 'postgres://nobody@127.0.0.1:1/none' })],
      providers: [Repo],
    })
    class AppModule {}
    const app = await Test.createTestingModule(AppModule)
      .overrideProvider(getDrizzleToken<Db>())
      .useFactory(() => drizzleInMemory<Db>({ ...rel, setup: (c) => c.run(DDL) }))
      .compile();

    expect(await app.get(Repo).count()).toBe(0);
    const manager = app.get(getConnectionManagerToken());

    expect(manager.owned).toBe(true);
    const client = manager.client as Database;

    await app.close();
    expect(() => client.query('select 1').get()).toThrow();
  });

  test('@InjectDrizzle() gets an overridden database, like inject()', async () => {
    class Both {
      @InjectDrizzle() readonly decorated!: Db;
      readonly injected = inject(getDrizzleToken<Db>());
    }
    @Module({
      imports: [DrizzleModule.forRoot({ connection: 'postgres://nobody@127.0.0.1:1/none' })],
      providers: [Both],
    })
    class AppModule {}
    const fake = await drizzleInMemory<Db>({ ...rel, setup: (c) => c.run(DDL) });
    const app = await Test.createTestingModule(AppModule)
      .overrideProvider(getDrizzleToken<Db>())
      .useValue(fake)
      .compile();

    expect(app.get(Both).decorated).toBe(fake);
    expect(app.get(Both).injected).toBe(fake);
    // drizzleInMemory() follows the module's transactions, like the database it replaces.
    const host = app.get(getTransactionHostToken<Db>());

    await host
      .withTransaction(async () => {
        await fake.insert(users).values({ id: 1, name: 'rolled back' });
        expect(await fake.select().from(users)).toHaveLength(1);
        throw new Error('roll back');
      })
      .catch(() => {});
    expect(await fake.select().from(users)).toEqual([]);
    await app.close();
  });

  test('drizzleCheck() pings the database', async () => {
    const client = sqlite();
    const app = await boot([
      DrizzleModule.forRoot({ drizzle, client }),
      HealthModule.forRoot({ cacheTtl: 0, details: true, logger: quiet }),
    ]);
    const health = app.get(HealthCheckService);

    expect((await health.check([drizzleCheck()])).status).toBe('ok');
    client.close();
    const down = await health.check([drizzleCheck()]);

    expect(down.status).toBe('error');
    expect(Object.keys(down.error ?? {})).toEqual(['drizzle']);
    const missing = await health.check([drizzleCheck({ connection: 'nope' })]);

    expect(missing.status).toBe('error');
  });
});
