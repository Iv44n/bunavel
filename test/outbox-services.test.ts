import { afterEach, describe, expect, test } from 'bun:test';
import { SQL } from 'bun';
import { Bunavel, Module, type Application, type Class } from 'bunavel';
import { HealthCheckService, HealthModule, outboxCheck } from 'bunavel/health';
import {
  Outbox,
  OutboxInbox,
  OutboxModule,
  OutboxRelay,
  OutboxStore,
  queuePublisher,
  type OutboxMessage,
  type OutboxModuleOptions,
} from 'bunavel/outbox';
import { QueueModule, QueueRegistry } from 'bunavel/queue';

/*
 * Against real services:
 *   TEST_PG_URL=postgres://postgres@127.0.0.1:5432/test
 *   TEST_REDIS_URL=redis://127.0.0.1:6379
 */
const PG_URL = process.env.TEST_PG_URL;
const REDIS_URL = process.env.TEST_REDIS_URL;

if (process.env.TEST_REQUIRE_SERVICES && !PG_URL)
  throw new Error('TEST_PG_URL is required when TEST_REQUIRE_SERVICES is set');

if (process.env.TEST_REQUIRE_SERVICES && !REDIS_URL)
  throw new Error('TEST_REDIS_URL is required when TEST_REQUIRE_SERVICES is set');

const quiet = { debug() {}, warn() {}, error() {} };
const run = Bun.randomUUIDv7().replaceAll('-', '').slice(-10);
let seq = 0;
const apps: Application[] = [];
const clients: SQL[] = [];
const tables: string[] = [];

afterEach(async () => {
  while (apps.length) await apps.pop()!.close();

  if (tables.length && PG_URL) {
    const admin = new SQL(PG_URL);

    for (const t of tables.splice(0)) await admin.unsafe(`drop table if exists "${t}"`);

    await admin.close();
  }

  while (clients.length) await clients.pop()!.close();
});

function pg(max = 5): SQL {
  const sql = new SQL({ url: PG_URL!, max });

  clients.push(sql);

  return sql;
}

/** Fresh table names per test, dropped afterwards. */
function names() {
  const n = ++seq;
  const table = `ob_${run}_${n}`;
  const inboxTable = `ib_${run}_${n}`;

  tables.push(table, inboxTable, `${table}_migrations`);

  return { table, inboxTable };
}

async function boot(
  options: OutboxModuleOptions,
  imports: unknown[] = [],
  providers: Class[] = [],
): Promise<Application> {
  @Module({
    imports: [
      ...(imports as Class[]),
      OutboxModule.forRoot({ logger: quiet, relay: { enabled: false }, ...options }),
    ],
    providers,
  })
  class AppModule {}
  const app = await Bunavel.create(AppModule);

  apps.push(app);
  await app.init();

  return app;
}

describe.skipIf(!PG_URL)('outbox on Postgres (TEST_PG_URL)', () => {
  test('atomicity: committed messages publish, rolled-back ones never do', async () => {
    const t = names();
    const sql = pg();
    const seen: OutboxMessage[] = [];
    const app = await boot({ sql, ...t, publishers: { fn: (m) => void seen.push(m) } });
    const outbox = app.get(Outbox);

    await expect(
      sql.begin(async (tx) => {
        await outbox.add(tx, { topic: 'gone', payload: 1 });
        throw new Error('rollback');
      }),
    ).rejects.toThrow('rollback');
    await sql.begin((tx) =>
      outbox.add(tx, { topic: 'kept', key: 'k', payload: { nested: [1, 'two', null] } }),
    );
    expect(await app.get(OutboxRelay).runOnce()).toMatchObject({ claimed: 1, published: 1 });
    expect(seen.map((m) => [m.topic, m.payload])).toEqual([['kept', { nested: [1, 'two', null] }]]);
  });

  test('concurrent relays never claim one message twice, and keep per-key order', async () => {
    const t = names();
    const counts = new Map<string, number>();
    const byKey = new Map<string, number[]>();

    const publish = async (m: OutboxMessage) => {
      counts.set(m.id, (counts.get(m.id) ?? 0) + 1);

      if (m.key) byKey.set(m.key, [...(byKey.get(m.key) ?? []), m.payload as number]);

      await Bun.sleep(Math.random() * 3);
    };

    const relays: Application[] = [];

    for (let i = 0; i < 4; i++)
      relays.push(
        await boot({
          sql: pg(4),
          ...t,
          publishers: { fn: publish },
          relay: { enabled: false, batchSize: 13, concurrency: 5 },
        }),
      );

    const producer = relays[0]!.get(Outbox);
    const total = 400;

    await producer.sql.begin((tx) =>
      producer.add(
        tx,
        Array.from({ length: total }, (_, i) => ({
          topic: 't',
          key: i % 2 ? `key-${i % 10}` : undefined,
          payload: i,
        })),
      ),
    );

    const drain = async (app: Application) => {
      for (let idle = 0; idle < 3;) {
        const r = await app.get(OutboxRelay).runOnce();

        idle = r.claimed ? 0 : idle + 1;
      }
    };

    await Promise.all(relays.flatMap((a) => [drain(a), drain(a)]));
    expect(counts.size).toBe(total);
    expect([...counts.values()].filter((n) => n !== 1)).toEqual([]);

    for (const list of byKey.values()) expect(list).toEqual([...list].sort((a, b) => a - b));

    expect(await producer.stats()).toMatchObject({ pending: 0, inFlight: 0 });
  });

  test('writers of one key serialize, so seq order is commit order', async () => {
    const t = names();
    const seen: unknown[] = [];
    const app = await boot({
      sql: pg(),
      ...t,
      publishers: { fn: (m) => void seen.push(m.payload) },
    });
    const outbox = app.get(Outbox);
    let firstAdded!: () => void;
    const added = new Promise<void>((resolve) => (firstAdded = resolve));
    const first = outbox.sql.begin(async (tx) => {
      await outbox.add(tx, { topic: 't', key: 'acct-1', payload: 'first' });
      firstAdded();
      await Bun.sleep(150);
    });

    await added;
    const t0 = performance.now();

    await outbox.sql.begin((tx) =>
      outbox.add(tx, { topic: 't', key: 'acct-1', payload: 'second' }),
    );
    expect(performance.now() - t0).toBeGreaterThan(100); // waited for the first commit
    await first;
    const relay = app.get(OutboxRelay);

    await relay.runOnce();
    await relay.runOnce();
    expect(seen).toEqual(['first', 'second']);
  });

  test('a crashed claim is redelivered after its lease; its late ack is fenced', async () => {
    const t = names();
    const seen: OutboxMessage[] = [];
    const app = await boot({
      sql: pg(),
      ...t,
      relay: { enabled: false, lease: 200 },
      publishers: { fn: (m) => void seen.push(m) },
    });
    const outbox = app.get(Outbox);

    await outbox.sql.begin((tx) => outbox.add(tx, { topic: 't', payload: 1 }));
    const store = app.get(OutboxStore);
    const [crashed] = await store.claim(10, 200, 'dead-relay');

    expect((await app.get(OutboxRelay).runOnce()).claimed).toBe(0);
    await Bun.sleep(250);
    expect(await app.get(OutboxRelay).runOnce()).toMatchObject({ claimed: 1, published: 1 });
    expect(seen[0]!.attempt).toBe(2);
    expect(await store.complete(Number(crashed!.seq), 'dead-relay', false)).toBe(false);
  });

  test('LISTEN/NOTIFY wakes the relay on commit; polling alone waits for the interval', async () => {
    const t = names();

    const latency = async (listen: boolean) => {
      const arrived: number[] = [];
      const relayApp = await boot({
        sql: pg(),
        ...t,
        relay: { enabled: true, listen, pollInterval: 1500 },
        publishers: { fn: () => void arrived.push(performance.now()) },
      });

      await Bun.sleep(100); // the first round ran; the loop now waits for 1.5 s
      // Another app (another instance) commits the message: no in-process wakeup.
      const producer = await boot({ sql: pg(), ...t });
      const outbox = producer.get(Outbox);
      const committed = performance.now();

      await outbox.sql.begin((tx) => outbox.add(tx, { topic: 't', payload: listen }));

      while (arrived.length === 0) await Bun.sleep(2);

      const ms = arrived[0]! - committed;

      await producer.close();
      await relayApp.close();
      apps.length = 0;

      return ms;
    };

    const notified = await latency(true);
    const polled = await latency(false);

    console.log(
      `outbox wakeup: LISTEN/NOTIFY ${notified.toFixed(1)}ms, polling (1.5s interval) ${polled.toFixed(1)}ms`,
    );
    expect(notified).toBeLessThan(250);
    expect(polled).toBeGreaterThan(notified);
    expect(polled).toBeGreaterThan(500);
  });

  test('a start that fails (leader without LocksModule) leaves no LISTEN connection open', async () => {
    const t = names();
    const channel = `${t.table}_ready`;
    const admin = pg(1);
    const listeners = async () =>
      Number(
        (
          await admin<Array<{ n: number | string }>>`
            select count(*) as n from pg_stat_activity
             where query ilike 'listen%' and position(${channel} in query) > 0`
        )[0]!.n,
      );
    const ok = await boot({ sql: pg(), ...t, relay: { enabled: true } });

    expect(await listeners()).toBe(1); // the probe sees a live LISTEN
    await ok.close();
    apps.length = 0;
    const sql = pg();

    await expect(boot({ sql, ...t, relay: { enabled: true, leader: true } })).rejects.toThrow(
      /LocksModule/,
    );
    await Bun.sleep(50);
    expect(await listeners()).toBe(0);
  });

  test('the inbox dedups concurrent deliveries of one id across connections', async () => {
    const t = names();
    const app = await boot({ sql: pg(), ...t });
    const inbox = app.get(OutboxInbox);
    const ran: string[] = [];
    const deliver = (who: string) =>
      pg(1).begin((tx) =>
        inbox.processInTransaction(tx, 'ledger', 'msg-1', async () => {
          ran.push(who);
          await Bun.sleep(80); // the other delivery waits on the inbox row until this commits
        }),
      );
    const results = await Promise.all([deliver('a'), deliver('b')]);

    expect(ran).toHaveLength(1);
    expect(results.filter((r) => r.duplicate)).toHaveLength(1);
  });

  test('outboxCheck reads the backlog on Postgres', async () => {
    const t = names();
    const app = await boot({ sql: pg(), ...t }, [HealthModule.forRoot({ logger: false })]);
    const outbox = app.get(Outbox);

    await outbox.sql.begin((tx) => outbox.add(tx, [{ topic: 't', payload: 1 }]));
    const result = await app.get(HealthCheckService).check([outboxCheck({ maxBacklog: 0 })]);

    expect(result.error.outbox).toMatchObject({ status: 'down', pending: 1, ready: 1 });
  });

  test('ensureSchema is safe from several instances booting at once', async () => {
    const t = names();
    const booted = await Promise.all([1, 2, 3].map(() => boot({ sql: pg(), ...t })));

    expect(booted).toHaveLength(3);
  });
});

describe.skipIf(!PG_URL || !REDIS_URL)('queuePublisher (TEST_PG_URL + TEST_REDIS_URL)', () => {
  test('adds one BullMQ job per message, with the message id as jobId, even when redelivered', async () => {
    const t = names();
    const sql = pg();
    const queueName = `outbox-${run}-${seq}`;
    const app = await boot(
      { sql, ...t, publishers: { jobs: queuePublisher({ queue: queueName }) } },
      [
        QueueModule.forRoot({ connection: REDIS_URL, prefix: `outbox-test-${run}` }),
        QueueModule.registerQueue({ name: queueName }),
      ],
    );
    const outbox = app.get(Outbox);
    const [id] = await sql.begin((tx) =>
      outbox.add(tx, { topic: 'email.send', payload: { to: 'a@example.com' } }),
    );

    expect((await app.get(OutboxRelay).runOnce()).published).toBe(1);
    // Redeliver it (as after a crash between publish and ack).
    await sql.unsafe(`update "${t.table}" set status = 'pending'`);
    expect((await app.get(OutboxRelay).runOnce()).published).toBe(1);
    const queue = app.get(QueueRegistry).getQueue(queueName)!;
    const jobs = await queue.getJobs(['waiting', 'delayed', 'active', 'completed']);

    expect(jobs.map((j) => [j.id, j.name, j.data])).toEqual([
      [id, 'email.send', { to: 'a@example.com' }],
    ]);
    await queue.obliterate({ force: true });
  });
});
