import { afterEach, describe, expect, test } from 'bun:test';
import { SQL } from 'bun';
import { Bunavel, Module, type Application } from 'bunavel';
import {
  Outbox,
  OutboxInbox,
  OutboxModule,
  OutboxRelay,
  OutboxStore,
  type OutboxMessage,
  type OutboxModuleOptions,
} from 'bunavel/outbox';

/*
 * Against real servers (each suite runs when its URL is set):
 *   TEST_MYSQL_URL=mysql://root:pw@127.0.0.1:3306/test?sslmode=require
 *   (TLS: a fresh mysql:8 refuses caching_sha2 password auth over plain TCP without it)
 *   TEST_MARIADB_URL=mariadb://root:pw@127.0.0.1:3307/test
 */
const TARGETS = [
  ['MySQL', process.env.TEST_MYSQL_URL],
  ['MariaDB', process.env.TEST_MARIADB_URL],
] as const;

for (const [label, url] of TARGETS)
  if (process.env.TEST_REQUIRE_SERVICES && !url)
    throw new Error(
      `TEST_${label.toUpperCase()}_URL is required when TEST_REQUIRE_SERVICES is set`,
    );

const quiet = { debug() {}, warn() {}, error() {} };
const run = Bun.randomUUIDv7().replaceAll('-', '').slice(-10);
let seq = 0;
const apps: Application[] = [];
const clients: SQL[] = [];
const tables: Array<{ url: string; names: string[] }> = [];

afterEach(async () => {
  while (apps.length) await apps.pop()!.close();

  for (const { url, names } of tables.splice(0)) {
    const admin = new SQL({ url, max: 1 });

    for (const t of names) await admin.unsafe(`drop table if exists \`${t}\``);

    await admin.close();
  }

  while (clients.length) await clients.pop()!.close();
});

for (const [label, url] of TARGETS)
  describe.skipIf(!url)(`outbox on ${label}`, () => {
    const client = (max = 5): SQL => {
      const sql = new SQL({ url: url!, max });

      clients.push(sql);

      return sql;
    };

    const names = () => {
      const table = `ob_${run}_${++seq}`;
      const inboxTable = `ib_${run}_${seq}`;

      tables.push({
        url: url!,
        names: [table, `${table}_keys`, inboxTable, `${table}_migrations`],
      });

      return { table, inboxTable };
    };

    const boot = async (options: OutboxModuleOptions, max = 5) => {
      @Module({
        imports: [
          OutboxModule.forRoot({
            logger: quiet,
            relay: { enabled: false },
            sql: client(max),
            ...options,
          }),
        ],
      })
      class AppModule {}
      const app = await Bunavel.create(AppModule);

      apps.push(app);
      await app.init();

      return app;
    };

    test('a committed message is published; a rolled-back one never exists', async () => {
      const seen: OutboxMessage[] = [];
      const app = await boot({ ...names(), publishers: { fn: (m) => void seen.push(m) } });
      const outbox = app.get(Outbox);

      await outbox.transaction((tx) =>
        outbox.add(tx, { topic: 't', key: 'k', payload: { n: 1 }, headers: { h: 'x' } }),
      );
      await outbox
        .transaction(async (tx) => {
          await outbox.add(tx, { topic: 't', key: 'k', payload: { n: 2 } });
          throw new Error('rollback');
        })
        .catch(() => {});
      expect(await app.get(OutboxRelay).runOnce()).toMatchObject({ claimed: 1, published: 1 });
      expect(seen.map((m) => [m.payload, m.headers, m.key])).toEqual([[{ n: 1 }, { h: 'x' }, 'k']]);
      expect(await outbox.stats()).toMatchObject({ pending: 0, dead: 0 });
    }, 30_000);

    test('four relays publish each message once, in key order', async () => {
      const nm = names();
      const log: Array<{ id: string; key: string; n: number }> = [];
      const publishers = {
        fn: async (m: OutboxMessage) => {
          log.push({ id: m.id, key: m.key!, n: (m.payload as { n: number }).n });
          await Bun.sleep(Math.random() * 3);
        },
      };
      const relays = await Promise.all(
        Array.from({ length: 4 }, () =>
          boot({ ...nm, publishers, relay: { enabled: false, batchSize: 7, concurrency: 3 } }),
        ),
      );
      const outbox = relays[0]!.get(Outbox);

      for (let n = 0; n < 8; n++)
        await outbox.transaction((tx) =>
          outbox.add(
            tx,
            Array.from({ length: 15 }, (_, k) => ({ topic: 't', key: `k${k}`, payload: { n } })),
          ),
        );

      const errors: unknown[] = [];

      await Promise.all(
        relays.map(async (app) => {
          for (let idle = 0; idle < 4;) {
            try {
              idle = (await app.get(OutboxRelay).runOnce()).claimed ? 0 : idle + 1;
            } catch (error) {
              errors.push(error);
            }

            if (idle) await Bun.sleep(10);
          }
        }),
      );
      expect(errors).toEqual([]);
      expect(log).toHaveLength(120);
      expect(new Set(log.map((l) => l.id)).size).toBe(120);
      const last = new Map<string, number>();

      for (const l of log) {
        expect(l.n).toBeGreaterThan(last.get(l.key) ?? -1);
        last.set(l.key, l.n);
      }
    }, 60_000);

    test('concurrent writers of new and hot keys never deadlock, and commit in seq order', async () => {
      const nm = names();
      const app = await boot({ ...nm, publishers: { fn: () => {} } }, 12);
      const outbox = app.get(Outbox);
      const errors: unknown[] = [];
      const committed: number[] = [];

      for (let round = 0; round < 12; round++)
        await Promise.all(
          Array.from({ length: 8 }, (_, i) =>
            outbox
              .transaction(async (tx) => {
                const key = round % 3 === 0 ? `fresh-${round}` : 'hot';

                await outbox.add(tx, { topic: 't', key, payload: round * 8 + i });
                await Bun.sleep(2);
                committed.push(round * 8 + i);
              })
              .catch((error: unknown) => void errors.push(error)),
          ),
        );

      expect(errors).toEqual([]);
      const sql = app.get(OutboxStore).sql;
      const rows = await sql<Array<{ payload: string; message_key: string }>>`
        select payload, message_key from ${sql(nm.table)} order by seq`;

      expect(rows).toHaveLength(96);
      // A key's messages are numbered (seq) in the order their transactions committed.
      const hot = (list: number[]) => list.filter((p) => Math.floor(p / 8) % 3 !== 0);

      expect(hot(rows.map((r) => Number(r.payload)))).toEqual(hot(committed));

      // Key-lock rows nobody has pending are swept with retention.
      for (let idle = 0; idle < 2;)
        idle = (await app.get(OutboxRelay).runOnce()).claimed ? 0 : idle + 1;

      expect((await app.get(OutboxRelay).sweep()).keys).toBe(5);
    }, 60_000);

    test('relays looping while writers commit: every message published, no claim errors', async () => {
      const nm = names();
      const published = new Set<string>();
      const relays = await Promise.all(
        Array.from({ length: 3 }, () =>
          boot(
            {
              ...nm,
              publishers: { fn: (m) => void published.add(m.id) },
              relay: { enabled: false, batchSize: 20 },
            },
            10,
          ),
        ),
      );
      const stop = new AbortController();
      const claimErrors: unknown[] = [];
      const loops = relays.map(async (app) => {
        while (!stop.signal.aborted) {
          await app
            .get(OutboxRelay)
            .runOnce()
            .catch((error: unknown) => void claimErrors.push(error));
          await Bun.sleep(1);
        }
      });
      const outbox = relays[0]!.get(Outbox);

      await Promise.all(
        Array.from({ length: 6 }, async (_, w) => {
          for (let i = 0; i < 25; i++)
            await outbox.transaction((tx) =>
              outbox.add(tx, [
                { topic: 't', key: `k${(w + i) % 5}`, payload: i },
                { topic: 't', payload: i },
              ]),
            );
        }),
      );

      for (let i = 0; i < 200 && published.size < 300; i++) await Bun.sleep(25);

      stop.abort();
      await Promise.all(loops);
      expect(claimErrors).toEqual([]);
      expect(published.size).toBe(300);
    }, 60_000);

    test('ids, keys and consumers are case-sensitive', async () => {
      const seen: string[] = [];
      const app = await boot({ ...names(), publishers: { fn: (m) => void seen.push(m.id) } });
      const outbox = app.get(Outbox);

      await outbox.transaction((tx) =>
        outbox.add(tx, [
          { id: 'Order-1', topic: 't', key: 'K', payload: 1 },
          { id: 'order-1', topic: 't', key: 'k', payload: 2 },
        ]),
      );
      expect((await app.get(OutboxRelay).runOnce()).published).toBe(2);
      expect(seen.sort()).toEqual(['Order-1', 'order-1']);
      const inbox = app.get(OutboxInbox);

      expect(await inbox.record('c', 'msg-1')).toBe(true);
      expect(await inbox.record('c', 'MSG-1')).toBe(true);
      expect(await inbox.record('C', 'msg-1')).toBe(true);
      expect(await inbox.record('c', 'msg-1')).toBe(false);
    }, 30_000);

    test('processInTransaction runs the work once across concurrent deliveries', async () => {
      const app = await boot({ ...names() }, 10);
      const inbox = app.get(OutboxInbox);
      const sql = app.get(OutboxStore).sql;
      let ran = 0;
      const results = await Promise.all(
        Array.from({ length: 6 }, () =>
          sql.begin((tx) =>
            inbox.processInTransaction(tx, 'billing', 'msg-1', async () => {
              ran++;
              await Bun.sleep(20);
            }),
          ),
        ),
      );

      expect(ran).toBe(1);
      expect(results.filter((r) => !r.duplicate)).toHaveLength(1);
    }, 30_000);
  });
