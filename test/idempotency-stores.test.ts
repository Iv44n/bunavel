import { afterAll, describe, expect, spyOn, test } from 'bun:test';
import { RedisClient, SQL } from 'bun';
import { Bunavel, Controller, Module, Post, type Ctx } from 'bunavel';
import {
  IdempotencyModule,
  Idempotent,
  MemoryIdempotencyStore,
  RedisIdempotencyStore,
  SqlIdempotencyStore,
  idempotencySchemaSql,
  sqlStore,
  type IdempotencyStore,
  type StoredResponse,
} from 'bunavel/idempotency';

/*
 * The store contract on every store. Memory and SQLite always run; the servers when their URL
 * is set:
 *   TEST_PG_URL=postgres://postgres:pw@127.0.0.1:5432/test
 *   TEST_MYSQL_URL=mysql://root:pw@127.0.0.1:3306/test
 *   TEST_REDIS_URL=redis://127.0.0.1:6379
 */
const PG_URL = process.env.TEST_PG_URL;
const MYSQL_URL = process.env.TEST_MYSQL_URL;
const REDIS_URL = process.env.TEST_REDIS_URL;

if (process.env.TEST_REQUIRE_SERVICES && (!PG_URL || !MYSQL_URL || !REDIS_URL))
  throw new Error('TEST_PG_URL, TEST_MYSQL_URL and TEST_REDIS_URL are required');

const run = Bun.randomUUIDv7().replaceAll('-', '').slice(-8);
let seq = 0;
const cleanups: Array<() => Promise<unknown>> = [];

afterAll(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

const response = (text: string, status = 201): StoredResponse => ({
  status,
  headers: [
    ['content-type', 'application/octet-stream'],
    ['location', '/x/1'],
  ],
  body: new Uint8Array([...new TextEncoder().encode(text), 0, 255, 1]),
});

function sqlFactory(url: string, dialect: 'postgres' | 'mysql' | 'sqlite') {
  return async (): Promise<IdempotencyStore> => {
    const sql = url === ':memory:' ? new SQL(':memory:') : new SQL({ url, max: 8 });
    const table = `idem_${run}_${++seq}`;
    const store = new SqlIdempotencyStore(sql, { table, migrate: true, pruneInterval: 0 });

    await store.init();
    cleanups.push(async () => {
      const q = dialect === 'mysql' ? '`' : '"';

      await sql.unsafe(`drop table if exists ${q}${table}${q}`);
      await sql.close();
    });

    return store;
  };
}

const TARGETS: Array<[string, (() => Promise<IdempotencyStore>) | undefined]> = [
  ['memory', async () => new MemoryIdempotencyStore()],
  ['SQLite', sqlFactory(':memory:', 'sqlite')],
  ['Postgres', PG_URL ? sqlFactory(PG_URL, 'postgres') : undefined],
  ['MySQL', MYSQL_URL ? sqlFactory(MYSQL_URL, 'mysql') : undefined],
  [
    'Redis',
    REDIS_URL
      ? async () => {
          const client = new RedisClient(REDIS_URL);

          cleanups.push(async () => client.close());
          const store = new RedisIdempotencyStore(client, { prefix: `idem:${run}:${++seq}:` });

          await store.init();

          return store;
        }
      : undefined,
  ],
];

for (const [label, make] of TARGETS)
  describe.skipIf(!make)(`idempotency store: ${label}`, () => {
    test('claim, then the record; complete stores the response (binary-safe)', async () => {
      const store = await make!();
      const first = await store.claim('k', 'fp', 5000);

      expect(first.claimed).toBe(true);
      const second = await store.claim('k', 'fp', 5000);

      expect(second).toEqual({ claimed: false, record: { state: 'pending', fingerprint: 'fp' } });
      const token = (first as { token: string }).token;

      expect(await store.complete('k', 'wrong', response('a'), 60_000)).toBe(false);
      expect(await store.complete('k', token, response('a'), 60_000)).toBe(true);
      const record = await store.get('k');

      expect(record?.state).toBe('done');

      if (record?.state !== 'done') throw new Error('unreachable');

      expect(record.fingerprint).toBe('fp');
      expect(record.response.status).toBe(201);
      expect(record.response.headers).toEqual(response('a').headers);
      expect([...record.response.body]).toEqual([...response('a').body]);
      // Done: no longer releasable or renewable.
      expect(await store.release('k', token)).toBe(false);
      expect(await store.renew('k', token, 5000)).toBe(false);
      expect((await store.claim('k', 'fp', 5000)).claimed).toBe(false);
    });

    test('release frees the key, owner-checked', async () => {
      const store = await make!();
      const c = (await store.claim('r', 'fp', 5000)) as { token: string };

      expect(await store.release('r', 'other')).toBe(false);
      expect(await store.release('r', c.token)).toBe(true);
      expect(await store.get('r')).toBeUndefined();
      expect((await store.claim('r', 'fp2', 5000)).claimed).toBe(true);
    });

    test('an expired claim is taken over; the old token loses', async () => {
      const store = await make!();
      const old = (await store.claim('e', 'fp', 40)) as { token: string };

      await Bun.sleep(80);
      const fresh = await store.claim('e', 'fp2', 5000);

      expect(fresh.claimed).toBe(true);
      expect(await store.complete('e', old.token, response('late'), 60_000)).toBe(false);
      expect(await store.renew('e', old.token, 5000)).toBe(false);
      expect(await store.get('e')).toEqual({ state: 'pending', fingerprint: 'fp2' });
    });

    test('parallel renewals in the same instant all keep the claim', async () => {
      const store = await make!();
      const c = (await store.claim('pr', 'fp', 5000)) as { token: string };
      const renewed = await Promise.all(
        Array.from({ length: 8 }, () => store.renew('pr', c.token, 5000)),
      );

      expect(renewed.every(Boolean)).toBe(true);
    });

    test('renew keeps a claim alive past its first lock', async () => {
      const store = await make!();
      const c = (await store.claim('n', 'fp', 80)) as { token: string };

      await Bun.sleep(40);
      expect(await store.renew('n', c.token, 200)).toBe(true);
      await Bun.sleep(70);
      expect((await store.claim('n', 'fp', 80)).claimed).toBe(false);
    });

    test('a finished response expires after its ttl', async () => {
      const store = await make!();
      const c = (await store.claim('t', 'fp', 5000)) as { token: string };

      await store.complete('t', c.token, response('t'), 40);
      await Bun.sleep(80);
      expect(await store.get('t')).toBeUndefined();
      expect((await store.claim('t', 'fp', 5000)).claimed).toBe(true);
    });

    test('parallel claims: exactly one wins', async () => {
      const store = await make!();
      const results = await Promise.all(
        Array.from({ length: 20 }, () => store.claim('race', 'fp', 5000)),
      );

      expect(results.filter((r) => r.claimed)).toHaveLength(1);
    });

    test('parallel takeovers of an expired key: exactly one wins', async () => {
      const store = await make!();

      await store.claim('stale', 'fp', 20);
      await Bun.sleep(50);
      const results = await Promise.all(
        Array.from({ length: 20 }, () => store.claim('stale', 'fp', 5000)),
      );

      expect(results.filter((r) => r.claimed)).toHaveLength(1);
    });
  });

describe.skipIf(!PG_URL && !MYSQL_URL)('idempotency on a server, through the app', () => {
  let runs = 0;

  @Controller('/orders')
  class Orders {
    @Post('/')
    @Idempotent()
    async create(ctx: Ctx<'/'>) {
      runs++;
      await Bun.sleep(30);

      return ctx.status(201) && { run: runs };
    }
  }

  for (const url of [PG_URL, MYSQL_URL].filter(Boolean) as string[])
    test(`parallel duplicates on ${url.split(':')[0]}: one runs, the others 409`, async () => {
      runs = 0;
      const sql = new SQL({ url, max: 8 });
      const table = `idem_app_${run}_${++seq}`;

      cleanups.push(async () => {
        await sql.unsafe(`drop table if exists ${table}`);
        await sql.close();
      });
      @Module({
        imports: [IdempotencyModule.forRoot({ store: sqlStore({ sql, table }) })],
        controllers: [Orders],
      })
      class M {}
      const app = await Bunavel.create(M);

      try {
        const send = () =>
          app.handle('/orders', { method: 'POST', headers: { 'idempotency-key': 'o1' }, body: '' });
        const results = await Promise.all(Array.from({ length: 8 }, send));
        const statuses = results.map((r) => r.status).sort();

        expect(statuses.filter((s) => s === 201)).toHaveLength(1);
        expect(statuses.filter((s) => s === 409)).toHaveLength(7);
        const again = await send();

        expect(again.headers.get('idempotent-replayed')).toBe('true');
        expect(await again.json()).toEqual({ run: 1 });
        expect(runs).toBe(1);
      } finally {
        await app.close();
      }
    });
});

test('idempotencySchemaSql gives the DDL per dialect', () => {
  expect(idempotencySchemaSql('postgres')).toContain('bytea');
  expect(idempotencySchemaSql('mysql')).toContain('longblob');
  expect(idempotencySchemaSql('sqlite', { table: 'keys' })).toContain('"keys"');
  expect(() => idempotencySchemaSql('sqlite', { table: 'a.b' })).toThrow('table must be');
});

test('the SQL store with migrate off names the DDL to apply', async () => {
  const sql = new SQL(':memory:');
  const store = new SqlIdempotencyStore(sql, { migrate: false, pruneInterval: 0 });

  await expect(store.init()).rejects.toThrow("idempotencySchemaSql('sqlite')");
  await sql.close();
});

test('the SQL store prunes expired keys', async () => {
  const sql = new SQL(':memory:');
  const store = new SqlIdempotencyStore(sql, { pruneInterval: 0 });

  await store.init();
  await store.claim('a', 'f', 10);
  await store.claim('b', 'f', 60_000);
  await Bun.sleep(30);
  expect(await store.prune()).toBe(1);
  await sql.close();
});

test('the SQL store prunes again when init() follows close()', async () => {
  const sql = new SQL(':memory:');
  const store = new SqlIdempotencyStore(sql, { pruneInterval: 10 });
  const prune = spyOn(store, 'prune');

  await store.init();
  await store.close();
  await Bun.sleep(30);
  prune.mockClear();
  await store.init();
  await Bun.sleep(50);
  expect(prune).toHaveBeenCalled();
  await store.close();
  await sql.close();
});
