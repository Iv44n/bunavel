import { afterEach, describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { Bunavel, Module, type Application, type Class } from 'bunavel';
import {
  DrizzleModule,
  DrizzleTransactionHost,
  TransactionFinishedError,
  getConnectionManagerToken,
  getDrizzleToken,
  getTransactionHostToken,
  type DrizzleOptionsFactory,
} from 'bunavel/drizzle';
import { HealthCheckService, HealthModule, drizzleCheck } from 'bunavel/health';
import { drizzle, type SQLiteBunDatabase } from 'drizzle-orm/bun-sqlite';
import { integer, sqliteTable, text, withReplicas } from 'drizzle-orm/sqlite-core';

/* Transaction host edge cases on bun:sqlite: stale frames, savepoint hooks, turns, guards. */

const t = sqliteTable('t', { id: integer('id').primaryKey(), v: text('v').notNull() });

type Db = SQLiteBunDatabase;
const DDL = 'create table t (id integer primary key, v text not null)';
const quiet = { log() {}, warn() {} };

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

function sqlite(): Database {
  const client = new Database(':memory:');

  client.run(DDL);

  return client;
}

async function setup(client = sqlite(), extra: Record<string, unknown> = {}) {
  const app = await boot([DrizzleModule.forRoot({ drizzle, client, ...extra })]);
  const host = app.get(getTransactionHostToken<Db>(extra.name as string | undefined));
  const add = (id: number, v = 'x') => host.tx.insert(t).values({ id, v });
  const ids = () =>
    (client.query('select id from t order by id').all() as { id: number }[]).map((r) => r.id);

  return { app, host, add, ids, client };
}

describe('DrizzleTransactionHost: ended transactions', () => {
  test('a timer started in a transaction sees none after commit, and starts its own', async () => {
    const { host, add, ids } = await setup();
    let late!: Promise<unknown>;

    await host.withTransaction(async () => {
      await add(1);
      late = new Promise((resolve) =>
        setTimeout(async () => {
          const active = host.isTransactionActive();
          const sameDb = host.tx === host.db;
          const rolledBack = await host
            .withTransaction(async () => {
              await add(2);
              await Bun.sleep(1);
              throw new Error('roll back 2');
            })
            .catch((e: Error) => e.message);
          const hook = await host.afterCommit(() => {}).catch((e: unknown) => e);

          resolve({ active, sameDb, rolledBack, hook });
        }, 5),
      );
    });
    const seen = (await late) as Record<string, unknown>;

    expect(seen.active).toBe(false);
    expect(seen.sameDb).toBe(true);
    expect(seen.rolledBack).toBe('roll back 2');
    expect(seen.hook).toBeInstanceOf(TransactionFinishedError);
    expect(ids()).toEqual([1]);
  });

  test("afterCommit in a rolled-back savepoint doesn't fire; a released one's does", async () => {
    const { host } = await setup();
    const fired: string[] = [];

    await host.withTransaction(async () => {
      await host
        .withTransaction({ propagation: 'nested' }, async () => {
          await host.afterCommit(() => void fired.push('rolled back'));
          throw new Error('inner');
        })
        .catch(() => {});
      await host.withTransaction({ propagation: 'nested' }, async () => {
        await host.withTransaction({ propagation: 'nested' }, async () => {
          await host.afterCommit(() => void fired.push('released'));
        });
      });
      expect(fired).toEqual([]); // waits for the outer commit
    });
    expect(fired).toEqual(['released']);
  });

  test('config on a call that joins or nests is refused', async () => {
    const { host } = await setup();

    await host.withTransaction(async () => {
      await expect(
        host.withTransaction({ config: { behavior: 'immediate' } }, async () => {}),
      ).rejects.toThrow(/config applies only when a transaction starts/);
      await expect(
        host.withTransaction(
          { propagation: 'nested', config: { behavior: 'immediate' } },
          async () => {},
        ),
      ).rejects.toThrow(/savepoint/);
    });
  });
});

describe('DrizzleTransactionHost: SQLite turns', () => {
  test('withTransaction inside withoutTransaction inside a transaction throws, no deadlock', async () => {
    const { host, add, ids } = await setup();

    await host.withTransaction(async () => {
      await add(1);
      await host.withoutTransaction(async () => {
        expect(host.isTransactionActive()).toBe(false);
        expect(host.tx).toBe(host.db);
        await expect(host.withTransaction(async () => {})).rejects.toThrow(
          /inside withoutTransaction\(\) can't run on SQLite/,
        );
      });
    });
    expect(await host.withTransaction(async () => 'next one runs')).toBe('next one runs');
    expect(ids()).toEqual([1]);
  });

  test('acquireTimeout fails a waiting transaction, naming the database', async () => {
    const { host } = await setup(sqlite(), { name: 'slow', acquireTimeout: 50 });
    let release!: () => void;
    const holder = host.withTransaction(() => new Promise<void>((r) => (release = r)));

    await expect(host.withTransaction(async () => {})).rejects.toThrow(
      /DrizzleTransactionHost\(slow\): waited 50ms/,
    );
    release();
    await holder;
    expect(await host.withTransaction(async () => 'free again')).toBe('free again');
  });

  test('two databases on one Database take turns together', async () => {
    const client = sqlite();
    const app = await boot([
      DrizzleModule.forRoot({ drizzle, client }),
      DrizzleModule.forRoot({ name: 'second', drizzle, client }),
    ]);
    const a = app.get(getTransactionHostToken<Db>());
    const b = app.get(getTransactionHostToken<Db>('second'));
    const results = await Promise.allSettled([
      a.withTransaction(async () => {
        await a.tx.insert(t).values({ id: 1, v: 'a' });
        await Bun.sleep(5);
        await a.tx.insert(t).values({ id: 2, v: 'a' });
      }),
      b.withTransaction(async () => {
        await b.tx.insert(t).values({ id: 10, v: 'b' });
        await Bun.sleep(1);
        throw new Error('b rolls back');
      }),
    ]);

    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'rejected']);
    expect(client.query('select id from t order by id').all()).toEqual([{ id: 1 }, { id: 2 }]);
  });
});

describe('db.transaction() guard on bun:sqlite', () => {
  test('a callback returning a promise rolls back what ran before its await', async () => {
    const { app, ids } = await setup();
    const db = app.get(getDrizzleToken<Db>());

    // drizzle-orm v1's types refuse an async callback on a sync driver; the guard is for 0.45
    // and for code that gets past the types.
    expect(() =>
      db.transaction(((tx: Parameters<Parameters<Db['transaction']>[0]>[0]) =>
        (async () => {
          tx.insert(t).values({ id: 1, v: 'before await' }).run();
          await Bun.sleep(0);
        })()) as never),
    ).toThrow(/returned a promise or an unexecuted query/);
    expect(ids()).toEqual([]);
  });

  test('a callback returning an unexecuted query is refused, and nothing runs', async () => {
    const { app, ids } = await setup();
    const db = app.get(getDrizzleToken<Db>());

    expect(() =>
      db.transaction((tx) => tx.insert(t).values({ id: 1, v: 'x' }) as unknown as void),
    ).toThrow(/unexecuted query/);
    expect(ids()).toEqual([]);
    expect(db.transaction(() => 'sync is fine')).toBe('sync is fine');
  });
});

describe('DrizzleModule registration', () => {
  test('two databases with one name fail boot', async () => {
    await expect(
      boot([
        DrizzleModule.forRoot({ drizzle, client: sqlite() }),
        DrizzleModule.forRoot({ drizzle, client: sqlite() }),
      ]),
    ).rejects.toThrow(/"default" is registered twice/);
  });

  test('importing one forRoot() result twice is one registration', async () => {
    const shared = DrizzleModule.forRoot({ drizzle, client: sqlite() });

    @Module({ imports: [shared] })
    class Feature {}
    await boot([shared, Feature]);
  });

  test('createDrizzleOptions() gets the database name', async () => {
    const names: Array<string | undefined> = [];

    class Options implements DrizzleOptionsFactory {
      createDrizzleOptions(name?: string) {
        names.push(name);

        return { drizzle, client: sqlite() };
      }
    }
    await boot([
      DrizzleModule.forRootAsync({ useClass: Options }),
      DrizzleModule.forRootAsync({ name: 'reports', useClass: Options }),
    ]);
    expect(names.toSorted()).toEqual(['default', 'reports']);
  });

  test('withReplicas(): every client is pinged, and closed when owned', async () => {
    const primary = sqlite();
    const replica = sqlite();
    const db = withReplicas(drizzle({ client: primary }), [drizzle({ client: replica })]);
    const app = await boot([
      DrizzleModule.forRoot({ db, autoCloseConnection: true }),
      HealthModule.forRoot({ cacheTtl: 0, logger: quiet }),
    ]);
    const manager = app.get(getConnectionManagerToken());

    expect(manager.clients).toEqual([primary, replica]);
    const health = app.get(HealthCheckService);

    expect((await health.check([drizzleCheck()])).status).toBe('ok');
    replica.close();
    expect((await health.check([drizzleCheck()])).status).toBe('error');
    await app.close();
    apps.length = 0;
    expect(() => primary.query('select 1').get()).toThrow();
  });

  test('host typing: the database type flows to tx', () => {
    // Compile-time only: tx is the database or its transaction.
    const check = (host: DrizzleTransactionHost<Db>) => host.tx.select().from(t);

    expect(typeof check).toBe('function');
  });
});

describe('DrizzleTransactionHost: frames left running', () => {
  test('a savepoint still running after its transaction committed has ended too', async () => {
    const { host, add, ids } = await setup();
    const seen: Record<string, unknown> = {};
    let inner!: Promise<unknown>;

    await host.withTransaction(async () => {
      await add(1);
      inner = host.withTransaction({ propagation: 'nested' }, async () => {
        await Bun.sleep(20); // the outer transaction has committed by now
        seen.active = host.isTransactionActive();
        seen.hook = await host.afterCommit(() => {}).catch((e) => e);
        seen.own = await host
          .withTransaction(async () => {
            await add(2);
            throw new Error('rolls back its own transaction');
          })
          .catch((e: Error) => e.message);
      });
      inner.catch(() => {});
    });
    await inner.catch(() => {});
    expect(seen.active).toBe(false);
    expect(seen.hook).toBeInstanceOf(TransactionFinishedError);
    expect(seen.own).toBe('rolls back its own transaction');
    expect(ids()).toEqual([1]);
  });

  test('withoutTransaction() work left running after the transaction starts its own', async () => {
    const { host, add, ids } = await setup();
    let late!: Promise<unknown>;

    await host.withTransaction(async () => {
      await add(1);
      host.withoutTransaction(() => {
        late = (async () => {
          await Bun.sleep(20);

          return host.withTransaction(async () => {
            await add(2);

            return host.isTransactionActive();
          });
        })();
      });
    });
    expect(await late).toBe(true);
    expect(host.isTransactionActive()).toBe(false);
    expect(ids()).toEqual([1, 2]);
  });

  test('a transaction started from an ended one runs its hooks outside it', async () => {
    const { host } = await setup();
    let late!: Promise<string[]>;

    await host.withTransaction(async () => {
      late = (async () => {
        await Bun.sleep(10);
        const seen: string[] = [];

        await host.withTransaction(async () => {
          await host.afterCommit(async () => {
            seen.push('hook');
            await host.afterCommit(() => void seen.push('inner'));
          });
        });

        return seen;
      })();
    });
    expect(await late).toEqual(['hook', 'inner']);
  });
});
