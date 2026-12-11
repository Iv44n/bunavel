import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { RedisClient, SQL } from 'bun';
import { Bunavel, Module, type Application, type Class } from 'bunavel';
import {
  LeaderElection,
  Locks,
  LocksModule,
  OnOneInstance,
  PostgresLockStore,
  RedisLockStore,
  WithoutOverlapping,
  createLockTable,
  lockTableSql,
  memoryLockStore,
  postgresLockStore,
  redisLockStore,
  type LeadershipLostReason,
  type LockContext,
  type LockStore,
  type LockStoreFactory,
} from 'bunavel/locks';
import { lockStoreContract } from 'bunavel/locks/testing';
import { RedisModule } from 'bunavel/redis';
import { Interval, ScheduleModule } from 'bunavel/schedule';
import { SqlModule } from 'bunavel/sql';

const PG_URL = process.env.TEST_PG_URL;
const REDIS_URL = process.env.TEST_REDIS_URL;

if (process.env.TEST_REQUIRE_SERVICES && !PG_URL)
  throw new Error('TEST_PG_URL is required when TEST_REQUIRE_SERVICES is set');

if (process.env.TEST_REQUIRE_SERVICES && !REDIS_URL)
  throw new Error('TEST_REDIS_URL is required when TEST_REQUIRE_SERVICES is set');

const sleep = (ms: number) => Bun.sleep(ms);
const quiet = { debug() {}, warn() {}, error() {} };
const run = Bun.randomUUIDv7().replaceAll('-', '').slice(-12);

const apps: Application[] = [];

afterEach(async () => {
  while (apps.length) await apps.pop()!.close();
});

describe('lockStoreContract: memory store', () => {
  const store = memoryLockStore();

  for (const c of lockStoreContract(() => store)) test(c.name, c.run);
});

describe('lockStoreContract itself', () => {
  test('fails a store that grants a held key twice', async () => {
    const broken: LockStore = {
      acquire: () => Promise.resolve({ acquired: true, fencingToken: 1 }),
      renew: () => Promise.resolve(true),
      release: () => Promise.resolve(true),
    };
    const cases = lockStoreContract(() => broken);
    const held = cases.find((c) => c.name.startsWith('refuses a held key'))!;

    await expect(held.run()).rejects.toThrow(/granted to another owner/);
    const race = cases.find((c) => c.name.includes('concurrent acquirers on a free key'))!;

    await expect(race.run()).rejects.toThrow(/16 of 16 concurrent acquirers won/);
  });

  test('concurrent: false leaves out the race cases', () => {
    const cases = lockStoreContract(() => memoryLockStore(), { concurrent: false });

    expect(cases.some((c) => c.name.includes('concurrent'))).toBe(false);
    expect(() => lockStoreContract(() => memoryLockStore(), { callers: 1 })).toThrow(RangeError);
  });
});

/** Two app instances sharing `store`, running decorated jobs and an election. */
function crossInstanceSuite(
  name: string,
  makeStore: () => LockStore | LockStoreFactory,
  imports: () => unknown[] = () => [],
) {
  describe(`two app instances sharing the ${name} store`, () => {
    async function boot(providers: Class[]) {
      @Module({
        imports: [
          ...(imports() as Class[]),
          LocksModule.forRoot({ store: makeStore(), ttl: 600, handoverGrace: 0, logger: quiet }),
          ScheduleModule.forRoot(),
        ],
        providers,
      })
      class AppModule {}
      const app = await Bunavel.create(AppModule);

      apps.push(app);
      await app.init();

      return app;
    }

    test('@Interval + @OnOneInstance + @WithoutOverlapping: ticks run on one instance, never overlapping', async () => {
      const key = `${name}:tick:${run}`;

      class Ticker {
        runs = 0;
        active = 0;
        overlap = false;
        tokens = new Set<number>();
        @Interval(25)
        @OnOneInstance({ key, context: true })
        @WithoutOverlapping({ context: true })
        async tick(lock?: LockContext) {
          if (this.active++ > 0) this.overlap = true;

          this.runs++;
          this.tokens.add(lock!.fencingToken);
          await sleep(5);
          this.active--;
        }
      }
      const a = await boot([Ticker]);
      const b = await boot([Ticker]);

      await sleep(300);
      const ra = a.get(Ticker).runs;
      const rb = b.get(Ticker).runs;

      expect(ra + rb).toBeGreaterThanOrEqual(3);
      expect(Math.min(ra, rb)).toBe(0);
      const owner = ra > 0 ? a : b;

      expect(owner.get(Ticker).overlap).toBe(false);
      // A run lock per tick: each run has a new, greater token.
      expect(owner.get(Ticker).tokens.size).toBe(owner.get(Ticker).runs);

      // Close the owner: the other instance takes over on its next tick.
      const other = owner === a ? b : a;

      apps.splice(apps.indexOf(owner), 1);
      await owner.close();
      await sleep(150);
      expect(other.get(Ticker).runs).toBeGreaterThan(0);
    });

    test('@LeaderElection: one leader, handover when it closes', async () => {
      const key = `${name}:leader:${run}`;
      const events: string[] = [];

      const make = (who: string) => {
        @LeaderElection(key, { ttl: 300 })
        class Leader {
          onLeadershipAcquired(lock: LockContext) {
            events.push(`${who}:acquired:${lock.fencingToken}`);
          }
          onLeadershipLost(reason: LeadershipLostReason) {
            events.push(`${who}:lost:${reason}`);
          }
        }

        return Leader;
      };

      const a = await boot([make('a')]);

      await sleep(50);
      const b = await boot([make('b')]);

      await sleep(100);
      expect(events).toHaveLength(1);
      expect(events[0]).toStartWith('a:acquired:');
      apps.splice(apps.indexOf(a), 1);
      await a.close();
      await sleep(200);
      expect(events[1]).toBe('a:lost:shutdown');
      expect(events[2]).toStartWith('b:acquired:');
      expect(Number(events[2]!.split(':')[2])).toBeGreaterThan(Number(events[0]!.split(':')[2]));
      expect(b.get(Locks).isLeader(key)).toBe(true);
    });
  });
}

crossInstanceSuite(
  'memory',
  (() => {
    const shared = memoryLockStore();

    return () => shared;
  })(),
);

describe.skipIf(!PG_URL)('Postgres store (TEST_PG_URL)', () => {
  const table = `locks_test_${run}`;
  let sql: SQL;

  beforeAll(() => {
    sql = new SQL(PG_URL!, { max: 20 });
  });
  afterAll(async () => {
    await sql.unsafe(
      `drop table if exists "${table}"; drop sequence if exists "${table}_fencing_token_seq";` +
        `drop schema if exists "locks_schema_${run}" cascade; drop table if exists "${table}_mig"; drop sequence if exists "${table}_mig_fencing_token_seq"`,
    );
    await sql.close();
  });

  describe('lockStoreContract', () => {
    for (const c of lockStoreContract(() => new PostgresLockStore(sql, { table }), { callers: 16 }))
      test(c.name, c.run);
  });

  test('expiry is measured on the database clock', async () => {
    const store = new PostgresLockStore(sql, { table });
    const key = `db-clock:${run}`;

    await store.acquire(key, 'a', 5000);
    const [row] = await sql<Array<{ ms: number }>>`
      select extract(epoch from (expires_at - clock_timestamp())) * 1000 as ms
        from ${sql(table)} where key = ${key}`;

    expect(Number(row!.ms)).toBeGreaterThan(4500);
    expect(Number(row!.ms)).toBeLessThanOrEqual(5000);
    // Move the lease into the past on the DB clock: it is free, whatever this process's clock says.
    await sql`update ${sql(table)} set expires_at = clock_timestamp() - interval '1 millisecond' where key = ${key}`;
    expect(await store.renew(key, 'a', 5000)).toBe(false);
    expect((await store.acquire(key, 'b', 5000)).acquired).toBe(true);
  });

  test('release keeps the row, so tokens keep growing for the key', async () => {
    const store = new PostgresLockStore(sql, { table });
    const key = `row-kept:${run}`;
    const first = await store.acquire(key, 'a', 5000);

    await store.release(key, 'a');
    const [row] = await sql<
      Array<{ owner: string | null }>
    >`select owner from ${sql(table)} where key = ${key}`;

    expect(row).toEqual({ owner: null });
    // Even if the sequence were reset, greatest(nextval, previous + 1) keeps the order.
    await sql.unsafe(`alter sequence "${table}_fencing_token_seq" restart with 1`);
    const second = await store.acquire(key, 'b', 5000);

    expect(second.acquired && first.acquired && second.fencingToken > first.fencingToken).toBe(
      true,
    );
  });

  test('creating the table from many instances at once is safe; schemas and migrations work', async () => {
    const schema = `locks_schema_${run}`;

    await sql.unsafe(`create schema "${schema}"`);
    const stores = Array.from(
      { length: 8 },
      () => new PostgresLockStore(sql, { table: `${schema}.locks` }),
    );

    await Promise.all(stores.map((s) => s.init()));
    expect((await stores[0]!.acquire('k', 'a', 5000)).acquired).toBe(true);
    expect((await stores[1]!.acquire('k', 'b', 5000)).acquired).toBe(false);

    expect(lockTableSql(`${table}_mig`)).toContain(`create table if not exists "${table}_mig"`);
    await createLockTable(sql, { table: `${table}_mig` });
    const migrated = new PostgresLockStore(sql, { table: `${table}_mig`, createTable: false });

    expect((await migrated.acquire('m', 'a', 5000)).acquired).toBe(true);
    expect(() => new PostgresLockStore(sql, { table: 'bad name; drop' })).toThrow(/table must be/);
    expect(() => postgresLockStore({ table: 'a.b.c' })).toThrow(/table must be/);
  });

  test('under REPEATABLE READ / SERIALIZABLE defaults, losers get "not acquired", not 40001', async () => {
    for (const iso of ['repeatable\\ read', 'serializable']) {
      const url = new URL(PG_URL!);

      url.searchParams.set('options', `-c default_transaction_isolation=${iso}`);
      const strict = new SQL(url.toString(), { max: 16 });

      try {
        const [row] = await strict<
          Array<{ level: string }>
        >`select current_setting('transaction_isolation') as level`;

        expect(row!.level).toBe(iso.replace('\\', ''));
        const store = new PostgresLockStore(strict, { table });

        for (let round = 0; round < 5; round++) {
          const results = await Promise.all(
            Array.from({ length: 16 }, (_, i) =>
              store.acquire(`iso:${iso}:${round}:${run}`, `o${i}`, 5000),
            ),
          );

          expect(results.filter((r) => r.acquired)).toHaveLength(1);
        }
      } finally {
        await strict.close();
      }
    }
  });

  test('createTable: false checks the table and sequence exist at boot', async () => {
    @Module({
      imports: [
        LocksModule.forRoot({
          store: postgresLockStore({ sql, table: `never_migrated_${run}`, createTable: false }),
          logger: quiet,
        }),
      ],
    })
    class Unmigrated {}
    await expect(Bunavel.create(Unmigrated)).rejects.toThrow(
      new RegExp(
        `table "never_migrated_${run}" and sequence "never_migrated_${run}_fencing_token_seq" not found`,
      ),
    );
    // Migrated: boots.
    @Module({
      imports: [
        LocksModule.forRoot({
          store: postgresLockStore({ sql, table, createTable: false }),
          logger: quiet,
        }),
      ],
    })
    class Migrated {}
    const app = await Bunavel.create(Migrated);

    apps.push(app);
  });

  test('refuses a non-Postgres connection', () => {
    const sqlite = new SQL({ adapter: 'sqlite', filename: ':memory:' });

    expect(() => new PostgresLockStore(sqlite)).toThrow(
      /needs a PostgreSQL connection, got a sqlite one/,
    );
  });

  test('postgresLockStore() uses SqlModule (named connections too) and creates its table at boot', async () => {
    const named = `${table}_named`;

    @Module({
      imports: [
        SqlModule.forRoot({ name: 'locks', url: PG_URL! }),
        LocksModule.forRoot({
          store: postgresLockStore({ connection: 'locks', table: named }),
          logger: quiet,
        }),
      ],
    })
    class M {}
    const app = await Bunavel.create(M);

    apps.push(app);
    const [row] = await sql<Array<{ ok: boolean }>>`select to_regclass(${named}) is not null as ok`;

    expect(row!.ok).toBe(true);
    expect(await app.get(Locks).withLock('via-module', (l) => l.fencingToken > 0)).toBe(true);
    await sql.unsafe(`drop table "${named}"; drop sequence "${named}_fencing_token_seq"`);

    @Module({
      imports: [
        LocksModule.forRoot({ store: postgresLockStore({ connection: 'missing' }), logger: quiet }),
      ],
    })
    class Missing {}
    await expect(Bunavel.create(Missing)).rejects.toThrow(
      /no SqlModule connection named "missing"/,
    );
  });

  crossInstanceSuite(
    'postgres',
    () => postgresLockStore({ table }),
    () => [SqlModule.forRoot({ url: PG_URL!, max: 4 })],
  );
});

describe.skipIf(!REDIS_URL)('Redis store (TEST_REDIS_URL)', () => {
  const prefix = `bunavel-test:${run}:`;
  let client: RedisClient;

  beforeAll(() => {
    client = new RedisClient(REDIS_URL!);
  });
  afterAll(async () => {
    const keys = (await client.send('KEYS', [`${prefix}*`])) as string[];

    if (keys.length) await client.send('DEL', keys);

    client.close();
  });

  describe('lockStoreContract', () => {
    for (const c of lockStoreContract(() => new RedisLockStore(client, { prefix })))
      test(c.name, c.run);
  });

  test('keys and expiry live in Redis (PX on the server clock)', async () => {
    const store = new RedisLockStore(client, { prefix });
    const r = await store.acquire('px', 'owner-1', 5000);

    expect(r.acquired).toBe(true);
    expect(await client.get(`${prefix}lock:px`)).toBe('owner-1');
    const pttl = Number(await client.send('PTTL', [`${prefix}lock:px`]));

    expect(pttl).toBeGreaterThan(4500);
    expect(Number(await client.get(`${prefix}fencing-token`))).toBe(
      r.acquired ? r.fencingToken : -1,
    );
  });

  test('an unreachable Redis fails boot (init PINGs, bounded by storeTimeout)', async () => {
    const dead = new RedisClient('redis://127.0.0.1:1', {
      connectionTimeout: 200,
      autoReconnect: false,
    });

    @Module({
      imports: [
        LocksModule.forRoot({
          store: redisLockStore({ client: dead }),
          storeTimeout: 500,
          logger: quiet,
        }),
      ],
    })
    class Unreachable {}
    await expect(Bunavel.create(Unreachable)).rejects.toThrow(/setting up the lock store failed/);
    dead.close();
    await new RedisLockStore(client, { prefix }).init();
  });

  test('reloads its scripts after SCRIPT FLUSH (NOSCRIPT → EVAL)', async () => {
    const store = new RedisLockStore(client, { prefix });

    expect((await store.acquire('flush', 'a', 5000)).acquired).toBe(true);
    await client.send('SCRIPT', ['FLUSH']);
    expect(await store.renew('flush', 'a', 5000)).toBe(true);
    expect(await store.release('flush', 'a')).toBe(true);
  });

  crossInstanceSuite(
    'redis',
    () => redisLockStore({ prefix }),
    () => [RedisModule.forRoot(REDIS_URL!)],
  );
});
