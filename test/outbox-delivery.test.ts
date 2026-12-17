// Delivery guarantees at the edges (SQLite, always runs): app transactions on the single
// SQLite connection, leases running out mid-batch, crash loops, and process lifetime.
import { afterEach, describe, expect, test } from 'bun:test';
import { SQL } from 'bun';
import { Bunavel, Module, type Application } from 'bunavel';
import {
  Outbox,
  OutboxInbox,
  OutboxModule,
  OutboxRelay,
  OutboxStore,
  type OutboxEvent,
  type OutboxMessage,
  type OutboxModuleOptions,
} from 'bunavel/outbox';

const quiet = { debug() {}, warn() {}, error() {} };
const apps: Application[] = [];
const clients: SQL[] = [];

afterEach(async () => {
  while (apps.length) await apps.pop()!.close();

  while (clients.length) await clients.pop()!.close();
});

function memory(): SQL {
  const sql = new SQL(':memory:');

  clients.push(sql);

  return sql;
}

async function boot(options: OutboxModuleOptions): Promise<Application> {
  @Module({
    imports: [OutboxModule.forRoot({ logger: quiet, relay: { enabled: false }, ...options })],
  })
  class AppModule {}
  const app = await Bunavel.create(AppModule);

  apps.push(app);
  await app.init();

  return app;
}

const rows = (sql: SQL) =>
  sql<
    Array<{
      status: string;
      attempts: number;
      locked_by: string | null;
      dead_reason: string | null;
    }>
  >`
    select status, attempts, locked_by, dead_reason from bunavel_outbox_messages order by seq`;

describe('SQLite: the relay never joins an app transaction', () => {
  test('a running relay publishes nothing from transactions that roll back', async () => {
    const sql = memory();
    const seen: unknown[] = [];
    const app = await boot({
      sql,
      relay: { enabled: true, pollInterval: 10 },
      publishers: { fn: (m: OutboxMessage) => void seen.push(m.payload) },
    });
    const outbox = app.get(Outbox);

    for (let i = 0; i < 10; i++)
      await sql
        .begin(async (tx) => {
          await outbox.add(tx, { topic: 'charge.created', payload: i });
          await Bun.sleep(25); // the poll fires while the handler awaits I/O
          throw new Error('provider said no');
        })
        .catch(() => {});

    await Bun.sleep(60);
    expect(seen).toEqual([]);
    expect(await rows(sql)).toHaveLength(0);
  });

  test("the relay's writes wait for an open app transaction and survive its rollback", async () => {
    const sql = memory();
    const inPublish = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    const app = await boot({
      sql,
      publishers: {
        fn: async () => {
          inPublish.resolve();
          await gate.promise;
        },
      },
    });
    const outbox = app.get(Outbox);

    await outbox.transaction((tx) => outbox.add(tx, { topic: 't', payload: 1 }));
    const round = app.get(OutboxRelay).runOnce();

    await inPublish.promise;
    await sql
      .begin(async (tx) => {
        await tx`create table unrelated (a)`;
        gate.resolve(); // complete() is sent now, while this transaction is open
        await Bun.sleep(20);
        throw new Error('unrelated rollback');
      })
      .catch(() => {});
    expect((await round).published).toBe(1);
    expect((await rows(sql))[0]).toMatchObject({ status: 'published', locked_by: null });
  });

  test('inbox reads and records outside processInTransaction wait for an open transaction', async () => {
    const sql = memory();
    const app = await boot({ sql });
    const inbox = app.get(OutboxInbox);
    let recorded: Promise<boolean> | undefined;

    await sql
      .begin(async (tx) => {
        await tx`select 1`;
        recorded = inbox.record('mailer', 'm-1');
        await Bun.sleep(10);
        throw new Error('rollback');
      })
      .catch(() => {});
    expect(await recorded).toBe(true);
    expect(await inbox.has('mailer', 'm-1')).toBe(true);
    // Inside a transaction, the forms that take it don't wait for themselves.
    const seen = await sql.begin(async (tx) => {
      await inbox.record('mailer', 'm-2', tx);

      return inbox.has('mailer', 'm-2', tx);
    });

    expect(seen).toBe(true);
  });
});

describe('relay rounds that cannot start a publish', () => {
  test('claims slower than the start budget warn once and wait pollInterval instead of spinning', async () => {
    const sql = memory();
    const warnings: string[] = [];
    let published = 0;
    const app = await boot({
      sql,
      logger: { debug() {}, warn: (m: string) => void warnings.push(m), error() {} },
      relay: { enabled: false, lease: 200, publishTimeout: 160, batchSize: 5, pollInterval: 50 },
      publishers: { fn: () => void published++ },
    });
    const outbox = app.get(Outbox);

    await outbox.transaction((tx) =>
      outbox.add(
        tx,
        Array.from({ length: 20 }, (_, i) => ({ topic: 't', payload: i })),
      ),
    );
    const store = app.get(OutboxStore);
    const claim = store.claim.bind(store);
    let claims = 0;

    // A 30 ms claim round-trip; the budget to start a publish is 200 - 160 - 20 = 20 ms.
    store.claim = async (...args) => {
      claims++;
      const claimed = await claim(...args);

      await Bun.sleep(30);

      return claimed;
    };

    const relay = app.get(OutboxRelay);

    await relay.start();
    await Bun.sleep(500);
    await relay.stop();
    expect(published).toBe(0);
    // Each round is a claim (30 ms) plus the poll wait (50 ms): ~6 in 500 ms, not dozens.
    expect(claims).toBeGreaterThan(1);
    expect(claims).toBeLessThanOrEqual(8);
    expect(warnings.filter((w) => w.includes('started none'))).toHaveLength(1);
    expect(warnings[0]).toContain('20ms left to start a publish');
    expect((await rows(sql)).every((r) => r.attempts === 0 && r.locked_by === null)).toBe(true);
  });
});

describe('leases, crash loops and shutdown', () => {
  test('a batch stops starting publishes its lease cannot cover and hands the rest back', async () => {
    const sql = memory();
    const calls = new Map<string, number>();
    const events: OutboxEvent['type'][] = [];
    const app = await boot({
      sql,
      onEvent: (e) => events.push(e.type),
      relay: { enabled: false, lease: 1000, publishTimeout: 300, batchSize: 40, concurrency: 2 },
      publishers: {
        fn: async (m: OutboxMessage) => {
          calls.set(m.id, (calls.get(m.id) ?? 0) + 1);
          await Bun.sleep(100);
        },
      },
    });
    const outbox = app.get(Outbox);

    await outbox.transaction((tx) =>
      outbox.add(
        tx,
        Array.from({ length: 40 }, (_, i) => ({ topic: 't', payload: i })),
      ),
    );
    const t0 = performance.now();
    const first = await app.get(OutboxRelay).runOnce();

    // Starts stop ~600ms in (lease 1000 - publishTimeout 300 - headroom 100); the last ends by ~700ms.
    expect(performance.now() - t0).toBeLessThan(1000);
    expect(first.claimed).toBe(40);
    expect(first.published).toBeGreaterThan(0);
    expect(first.published + first.released).toBe(40);
    expect(first.released).toBeGreaterThan(0);
    const left = (await rows(sql)).filter((r) => r.status === 'pending');

    expect(left).toHaveLength(first.released);
    expect(left.every((r) => r.attempts === 0 && r.locked_by === null)).toBe(true);

    for (let idle = 0; idle < 2;)
      idle = (await app.get(OutboxRelay).runOnce()).claimed ? 0 : idle + 1;

    expect(calls.size).toBe(40);
    expect([...calls.values()].every((n) => n === 1)).toBe(true);
    expect(events).not.toContain('lease-lost');
  });

  test('a message claimed past retry.attempts without an outcome is dead-lettered unpublished', async () => {
    const sql = memory();
    const seen: unknown[] = [];
    const app = await boot({
      sql,
      retry: { attempts: 3 },
      relay: { enabled: false, lease: 20, publishTimeout: 10 },
      publishers: { fn: (m: OutboxMessage) => void seen.push(m.id) },
    });
    const outbox = app.get(Outbox);

    await outbox.transaction((tx) => outbox.add(tx, { topic: 't', payload: 1 }));
    const store = app.get(OutboxStore);

    // Three deliveries that took the process down: claimed, never acked.
    for (let i = 0; i < 3; i++) {
      expect(await store.claim(10, 20, `crashed-${i}`)).toHaveLength(1);
      await Bun.sleep(25);
    }

    const result = await app.get(OutboxRelay).runOnce();

    expect(result).toMatchObject({ claimed: 1, published: 0, deadLettered: 1 });
    expect(seen).toEqual([]);
    expect((await rows(sql))[0]).toMatchObject({ status: 'dead', dead_reason: 'exhausted' });
  });

  test('stop hands back unstarted messages at once, without waiting for the slowest publish', async () => {
    const sql = memory();
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const app = await boot({
      sql,
      relay: { enabled: true, pollInterval: 10, concurrency: 1, shutdownTimeout: 2000 },
      publishers: {
        fn: async () => {
          started.resolve();
          await release.promise;
        },
      },
    });
    const outbox = app.get(Outbox);

    await outbox.transaction((tx) =>
      outbox.add(
        tx,
        [1, 2, 3].map((n) => ({ topic: 't', payload: n })),
      ),
    );
    await started.promise;
    const closing = app.close();

    apps.length = 0;
    await Bun.sleep(50);
    // The publish in flight is still running; the two behind it are already free.
    const during = await rows(sql);

    expect(during.slice(1).every((r) => r.locked_by === null && r.attempts === 0)).toBe(true);
    release.resolve();
    await closing;
    expect((await rows(sql)).map((r) => r.status)).toEqual(['published', 'pending', 'pending']);
  });

  test('oldestPendingAgeMs ignores messages scheduled for later', async () => {
    const sql = memory();
    const app = await boot({ sql, publishers: { fn: () => {} } });
    const outbox = app.get(Outbox);

    await outbox.transaction((tx) => outbox.add(tx, { topic: 't', payload: 1, delay: '1h' }));
    expect(await outbox.stats()).toMatchObject({ pending: 1, ready: 0, oldestPendingAgeMs: null });
    await outbox.transaction((tx) => outbox.add(tx, { topic: 't', payload: 2 }));
    await Bun.sleep(20);
    const stats = await outbox.stats();

    expect(stats.pending).toBe(2);
    expect(stats.oldestPendingAgeMs).toBeGreaterThanOrEqual(15);
    expect(stats.oldestPendingAgeMs).toBeLessThan(1000);
  });

  test('retryIf gets (error, attempt, message)', async () => {
    const sql = memory();
    const calls: Array<[string, number, string]> = [];
    const app = await boot({
      sql,
      retry: {
        backoff: { delay: 1, jitter: 'none' },
        retryIf: (error, attempt, message) => {
          calls.push([(error as Error).message, attempt, message.topic]);

          return attempt < 2;
        },
      },
      publishers: {
        fn: () => {
          throw new Error('nope');
        },
      },
    });
    const outbox = app.get(Outbox);

    await outbox.transaction((tx) => outbox.add(tx, { topic: 'x.y', payload: 1 }));
    const relay = app.get(OutboxRelay);

    expect((await relay.runOnce()).retried).toBe(1);
    await Bun.sleep(5);
    expect((await relay.runOnce()).deadLettered).toBe(1);
    expect(calls).toEqual([
      ['nope', 1, 'x.y'],
      ['nope', 2, 'x.y'],
    ]);
  });
});

describe('process lifetime', () => {
  const spawn = (mode: string) =>
    Bun.spawn(['bun', `${import.meta.dir}/fixtures/outbox-exit.ts`], {
      env: { ...process.env, OUTBOX_EXIT_MODE: mode },
      stdout: 'pipe',
      stderr: 'inherit',
    });

  test('a relay-only worker stays up on its poll timer and keeps publishing', async () => {
    const child = spawn('stay');
    const exited = await Promise.race([child.exited, Bun.sleep(1000).then(() => 'running')]);

    child.kill();
    await child.exited;
    expect(exited).toBe('running');
    const out = await new Response(child.stdout).text();

    expect(out).toContain('booted');
    expect(out).toContain('published');
  }, 10_000);

  test('the worker exits by itself after app.close()', async () => {
    const child = spawn('close');
    const exited = await Promise.race([child.exited, Bun.sleep(5000).then(() => 'hung')]);

    if (exited === 'hung') child.kill();

    expect(exited).toBe(0);
    expect(await new Response(child.stdout).text()).toContain('closed');
  }, 10_000);
});
