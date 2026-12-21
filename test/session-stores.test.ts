import { afterAll, describe, expect, spyOn, test } from 'bun:test';
import { RedisClient, SQL } from 'bun';
import { Bunavel, Controller, Get, Module, Post, type Ctx } from 'bunavel';
import {
  MemorySessionStore,
  RedisSessionStore,
  SessionModule,
  SqlSessionStore,
  session,
  sessionSchemaSql,
  type SessionRecord,
  type SessionStore,
} from 'bunavel/session';
import { Browser, SECRET_A } from './fixtures/session-app';

/*
 * The store contract on every store, then a session through the app on each. Memory and
 * SQLite always run; the servers when their URL is set:
 *   TEST_PG_URL=postgres://postgres:pw@127.0.0.1:5432/test
 *   TEST_MYSQL_URL=mysql://root:pw@127.0.0.1:3306/test?sslmode=require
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

function sqlFactory(url: string, dialect: 'postgres' | 'mysql' | 'sqlite') {
  return async (): Promise<SessionStore> => {
    const sql = url === ':memory:' ? new SQL(':memory:') : new SQL({ url, max: 4 });
    const table = `sess_${run}_${++seq}`;
    const store = new SqlSessionStore(sql, { table, pruneInterval: 0 });

    await store.init();
    cleanups.push(async () => {
      const q = dialect === 'mysql' ? '`' : '"';

      await sql.unsafe(`drop table if exists ${q}${table}${q}`);
      await sql.close();
    });

    return store;
  };
}

const TARGETS: Array<[string, (() => Promise<SessionStore>) | undefined]> = [
  ['memory', async () => new MemorySessionStore()],
  ['SQLite', sqlFactory(':memory:', 'sqlite')],
  ['Postgres', PG_URL ? sqlFactory(PG_URL, 'postgres') : undefined],
  ['MySQL', MYSQL_URL ? sqlFactory(MYSQL_URL, 'mysql') : undefined],
  [
    'Redis',
    REDIS_URL
      ? async () => {
          const client = new RedisClient(REDIS_URL);

          cleanups.push(async () => client.close());
          const store = new RedisSessionStore(client, { prefix: `sess:${run}:${++seq}:` });

          await store.init();

          return store;
        }
      : undefined,
  ],
];

const record = (data: Record<string, unknown>): SessionRecord => ({
  data,
  createdAt: 1,
  lastSeen: 2,
});

@Controller('/s')
class Pages {
  @Get('/get')
  async get(ctx: Ctx<'/get'>) {
    return session(ctx).all();
  }
  @Post('/set')
  async set(ctx: Ctx<'/set'>) {
    await session<Record<string, unknown>>(ctx).assign((await ctx.readBody()) as object);

    return 'ok';
  }
  @Post('/regenerate')
  async regenerate(ctx: Ctx<'/regenerate'>) {
    await session(ctx).regenerate();

    return 'ok';
  }
}

for (const [label, make] of TARGETS)
  describe.skipIf(!make)(`session store: ${label}`, () => {
    test('create, get, update, touch, destroy; unicode and deep values survive', async () => {
      const store = await make!();
      const data = { user: 'Zoë 🚀', cart: [{ sku: 'a', qty: 2 }], n: null };

      await store.create('id-1', record(data), 60_000);
      expect(await store.get('id-1')).toEqual(record(data));
      // A touch moves lastSeen and the expiry, never the data.
      expect(await store.touch('id-1', 99, 60_000)).toBe(true);
      expect(await store.get('id-1')).toEqual({ ...record(data), lastSeen: 99 });
      expect(await store.update('id-1', record({ user: 'bob' }), 60_000)).toBe(true);
      expect((await store.get('id-1'))?.data).toEqual({ user: 'bob' });
      await store.destroy('id-1');
      expect(await store.get('id-1')).toBeUndefined();
      expect(await store.get('never')).toBeUndefined();
    });

    test('update and touch never bring back a destroyed session', async () => {
      const store = await make!();

      await store.create('gone', record({ user: 'ada' }), 60_000);
      await store.destroy('gone');
      expect(await store.update('gone', record({ user: 'ada' }), 60_000)).toBe(false);
      expect(await store.touch('gone', 5, 60_000)).toBe(false);
      expect(await store.get('gone')).toBeUndefined();
    });

    test('parallel identical touches and updates all find the session', async () => {
      const store = await make!();

      await store.create('busy', record({ a: 1 }), 60_000);

      for (let round = 0; round < 10; round++) {
        const now = Date.now();
        const touched = await Promise.all(
          Array.from({ length: 6 }, () => store.touch('busy', now, 60_000)),
        );

        expect(touched.every(Boolean)).toBe(true);
        const updated = await Promise.all(
          Array.from({ length: 4 }, () => store.update('busy', record({ a: 1 }), 60_000)),
        );

        expect(updated.every(Boolean)).toBe(true);
      }
    });

    test('a touch extends the expiry', async () => {
      const store = await make!();

      await store.create('t', record({ a: 1 }), 300);
      await Bun.sleep(150);
      expect(await store.touch('t', 3, 600)).toBe(true);
      await Bun.sleep(250);
      expect(await store.get('t')).toBeDefined();
    });

    test('entries expire after their ttl', async () => {
      const store = await make!();

      await store.create('short', record({ a: 1 }), 40);
      await Bun.sleep(80);
      expect(await store.get('short')).toBeUndefined();
    });

    test('parallel writers to different sessions do not mix', async () => {
      const store = await make!();

      await Promise.all(
        Array.from({ length: 20 }, (_, i) => store.create(`p${i}`, record({ i }), 60_000)),
      );
      const all = await Promise.all(Array.from({ length: 20 }, (_, i) => store.get(`p${i}`)));

      expect(all.map((r) => r?.data.i)).toEqual(Array.from({ length: 20 }, (_, i) => i));
    });

    test('through the app: set, read back, regenerate (the old id is gone)', async () => {
      const store = await make!();

      @Module({
        imports: [SessionModule.forRoot({ secret: SECRET_A, store })],
        controllers: [Pages],
      })
      class M {}
      const app = await Bunavel.create(M);

      try {
        const browser = new Browser(app);

        await browser.fetch('/s/set', {
          method: 'POST',
          body: '{"user":"ada"}',
          headers: { 'content-type': 'application/json' },
        });
        expect(await browser.json('/s/get')).toEqual({ user: 'ada' });
        const old = browser.jar.get('sid')!;

        await browser.fetch('/s/regenerate', { method: 'POST' });
        expect(browser.jar.get('sid')).not.toBe(old);
        expect(await browser.json('/s/get')).toEqual({ user: 'ada' });
        const thief = new Browser(app);

        thief.jar.set('sid', old);
        expect(await thief.json('/s/get')).toEqual({});
      } finally {
        await app.close();
      }
    });
  });

test('the stores keep a hash of the id, not the id', async () => {
  const sql = new SQL(':memory:');
  const store = new SqlSessionStore(sql, { pruneInterval: 0 });

  await store.init();
  await store.create('plain-session-id', record({ a: 1 }), 60_000);
  const rows = await sql<Array<{ id: string }>>`select id from bunavel_sessions`;

  expect(rows[0]!.id).not.toContain('plain');
  expect(rows[0]!.id).toHaveLength(43);
  await sql.close();
});

test('the SQL store prunes expired sessions, and names its DDL when migrate is off', async () => {
  const sql = new SQL(':memory:');
  const off = new SqlSessionStore(sql, { migrate: false, pruneInterval: 0 });

  await expect(off.init()).rejects.toThrow("sessionSchemaSql('sqlite')");
  const store = new SqlSessionStore(sql, { pruneInterval: 0 });

  await store.init();
  await store.create('a', record({}), 10);
  await store.create('b', record({}), 60_000);
  await Bun.sleep(30);
  expect(await store.prune()).toBe(1);
  await sql.close();
  expect(sessionSchemaSql('mysql')).toContain('mediumtext');
  expect(sessionSchemaSql('postgres', { table: 'app.sessions' })).toContain('"app"."sessions"');
});

test('the SQL store sets up once for concurrent and repeated init(), and forgets a failed one', async () => {
  const sql = new SQL(':memory:');
  const unsafe = spyOn(sql, 'unsafe');
  const creates = () =>
    unsafe.mock.calls.filter(([text]) => String(text).startsWith('create ')).length;
  const store = new SqlSessionStore(sql, { table: 'sess_once', pruneInterval: 0 });

  await Promise.all([store.init(), store.init(), store.init()]);
  const ddl = creates();

  expect(ddl).toBe(sessionSchemaSql('sqlite').split(';\n').length);
  await store.init();
  expect(creates()).toBe(ddl);

  // migrate off and no table: the failure isn't kept, so init() after the fix succeeds.
  const table = 'sess_later';
  const off = new SqlSessionStore(sql, { table, migrate: false, pruneInterval: 0 });

  await expect(Promise.all([off.init(), off.init()])).rejects.toThrow('migrate is off');
  await sql.unsafe(sessionSchemaSql('sqlite', { table }).split(';\n')[0]!.replace(/;$/, ''));
  await off.init();
  await sql.close();
});

test('the SQL store prunes again when init() follows close()', async () => {
  const sql = new SQL(':memory:');
  const store = new SqlSessionStore(sql, { table: 'sess_reuse', pruneInterval: 10 });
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

test('the memory store drops the least recently used past max', async () => {
  const store = new MemorySessionStore({ max: 2 });

  await store.create('a', record({}), 60_000);
  await store.create('b', record({}), 60_000);
  await store.get('a'); // a is now the most recently used
  await store.create('c', record({}), 60_000);
  expect(await store.get('b')).toBeUndefined();
  expect(await store.get('a')).toBeDefined();
  expect(store.size).toBe(2);
});

test('the memory store at capacity keeps the session just created', async () => {
  const store = new MemorySessionStore({ max: 3 });

  for (const id of ['a', 'b', 'c']) await store.create(id, record({}), 60_000);

  for (const id of ['a', 'b', 'c']) await store.get(id); // every session is active

  await store.create('d', record({}), 60_000);
  expect(await store.get('d')).toBeDefined();
  expect(store.size).toBe(3);
});
