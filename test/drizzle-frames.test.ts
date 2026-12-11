import { afterEach, describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { Bunavel, Module, type Application } from 'bunavel';
import { DrizzleModule, getDrizzleToken, getTransactionHostToken } from 'bunavel/drizzle';
import { sql } from 'drizzle-orm';

/*
 * Work left running after a savepoint ended, while the transaction around it is still open,
 * on SQLite and (with TEST_PG_URL) Postgres: it carries on in that transaction.
 */
const PG_URL = process.env.TEST_PG_URL;
const TABLE = sql.raw(`dz_frames_${Bun.randomUUIDv7().replaceAll('-', '').slice(-10)}`);
const nested = { propagation: 'nested' as const };

interface Backend {
  name: string;
  skip: boolean;
  module: () => unknown;
  exec: (client: unknown, query: ReturnType<typeof sql>) => Promise<unknown>;
  ids: (db: unknown) => Promise<number[]>;
}

type Exec = { execute(q: unknown): Promise<unknown>; run(q: unknown): unknown };
type All = { all(q: unknown): unknown[] };

const backends: Backend[] = [
  {
    name: 'SQLite',
    skip: false,
    module: () => DrizzleModule.forRoot({ client: new Database(':memory:') }),
    exec: async (c, q) => (c as Exec).run(q),
    ids: async (db) =>
      ((db as All).all(sql`select id from ${TABLE} order by id`) as { id: number }[]).map(
        (r) => r.id,
      ),
  },
  {
    name: 'Postgres',
    skip: !PG_URL,
    module: () => DrizzleModule.forRoot({ connection: { url: PG_URL!, max: 4 } }),
    exec: (c, q) => (c as Exec).execute(q),
    ids: async (db) =>
      [
        ...((await (db as Exec).execute(sql`select id from ${TABLE} order by id`)) as {
          id: number;
        }[]),
      ].map((r) => r.id),
  },
];

for (const backend of backends) {
  describe.skipIf(backend.skip)(`DrizzleTransactionHost frames on ${backend.name}`, () => {
    let app: Application | undefined;

    afterEach(async () => {
      if (!app) return;

      await backend.exec(app.get(getDrizzleToken()), sql`drop table if exists ${TABLE}`);
      await app.close();
      app = undefined;
    });

    async function setup() {
      @Module({ imports: [backend.module() as never] })
      class AppModule {}
      app = await Bunavel.create(AppModule);
      await app.init();
      const db = app.get(getDrizzleToken());
      const host = app.get(getTransactionHostToken());

      await backend.exec(db, sql`drop table if exists ${TABLE}`);
      await backend.exec(db, sql`create table ${TABLE} (id integer primary key)`);
      const add = (id: number) => backend.exec(host.tx, sql`insert into ${TABLE} values (${id})`);

      return { db, host, add, ids: () => backend.ids(db) };
    }

    test('work left running from an ended savepoint joins the open transaction', async () => {
      const { host, add, ids } = await setup();
      const seen: Record<string, unknown> = {};
      let late!: Promise<void>;
      const hooks: string[] = [];
      const result = await host
        .withTransaction(async () => {
          await add(1);
          await host.withTransaction(nested, async () => {
            await add(2);
            late = (async () => {
              await Bun.sleep(15); // the savepoint was released; the outer is still open
              seen.active = host.isTransactionActive();
              await host.afterCommit(() => void hooks.push('late'));
              await add(3);
              seen.joined = await host.withTransaction(async () => {
                await add(4);

                return 'joined';
              });
            })();
          });
          await late;
          throw new Error('outer rolls back');
        })
        .catch((e: Error) => e.message);

      expect(result).toBe('outer rolls back');
      expect(seen).toEqual({ active: true, joined: 'joined' });
      expect(hooks).toEqual([]);
      expect(await ids()).toEqual([]);
    });

    test('its afterCommit callbacks wait for the open transaction to commit', async () => {
      const { host, add, ids } = await setup();
      const hooks: string[] = [];

      await host.withTransaction(async () => {
        let late!: Promise<void>;

        await host.withTransaction(nested, async () => {
          late = (async () => {
            await Bun.sleep(10);
            await add(5);
            await host.afterCommit(() => void hooks.push('late'));
            expect(hooks).toEqual([]);
          })();
        });
        await late;
      });
      expect(hooks).toEqual(['late']);
      expect(await ids()).toEqual([5]);
    });
  });
}
