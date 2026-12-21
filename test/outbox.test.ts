import { afterAll, afterEach, describe, expect, test } from 'bun:test';
import { SQL } from 'bun';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Bunavel, Module, type Application, type Class } from 'bunavel';
import { EventsModule, OnEvent } from 'bunavel/events';
import { HealthCheckService, HealthModule, outboxCheck } from 'bunavel/health';
import { Inngest, InngestModule } from 'bunavel/inngest';
import { LocksModule, memoryLockStore } from 'bunavel/locks';
import {
  NonRetryableMessageError,
  OnOutboxMessage,
  Outbox,
  OutboxDeadLetters,
  OutboxInbox,
  OutboxModule,
  OutboxRelay,
  OutboxSchemaError,
  OutboxStore,
  OutboxTransactionRequiredError,
  eventsPublisher,
  inngestPublisher,
  migrateOutboxSchema,
  outboxSchemaSql,
  outboxSchemaStatus,
  type OutboxEvent,
  type OutboxHandlerContext,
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

// SQLite files of the two-process test; removed whether it passes or not.
const tmp = mkdtempSync(join(tmpdir(), 'bunavel-outbox-'));

afterAll(() => rmSync(tmp, { recursive: true, force: true }));

function memory(): SQL {
  const sql = new SQL(':memory:');

  clients.push(sql);

  return sql;
}

async function boot(
  options: OutboxModuleOptions,
  providers: Class[] = [],
  imports: unknown[] = [],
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

/** A function publisher that records what it was given. */
function recorder(fail?: (m: OutboxMessage) => unknown) {
  const seen: OutboxMessage[] = [];

  const publish = async (m: OutboxMessage) => {
    seen.push(m);

    if (fail) await fail(m);
  };

  return { seen, publish };
}

const rows = (sql: SQL) =>
  sql<Array<{ id: string; status: string; attempts: number; locked_by: string | null }>>`
    select id, status, attempts, locked_by from bunavel_outbox_messages order by seq`;

describe('Outbox.add and the relay (SQLite)', () => {
  test('a committed message is published once, with its fields', async () => {
    const sql = memory();
    const pub = recorder();
    const app = await boot({ sql, publishers: { fn: pub.publish } });
    const outbox = app.get(Outbox);
    let ids: string[] = [];

    await sql.begin(async (tx) => {
      await tx`create table orders (id text primary key)`;
      await tx`insert into orders (id) values ('o1')`;
      ids = await outbox.add(tx, {
        topic: 'order.placed',
        key: 'o1',
        payload: { id: 'o1', total: 12 },
        headers: { trace: 't-1' },
      });
    });
    expect(ids).toHaveLength(1);
    const result = await app.get(OutboxRelay).runOnce();

    expect(result).toMatchObject({ claimed: 1, published: 1, retried: 0 });
    expect(pub.seen).toHaveLength(1);
    expect(pub.seen[0]).toMatchObject({
      id: ids[0],
      topic: 'order.placed',
      key: 'o1',
      payload: { id: 'o1', total: 12 },
      headers: { trace: 't-1' },
      attempt: 1,
    });
    expect((await rows(sql))[0]).toMatchObject({ status: 'published', locked_by: null });
    expect((await app.get(OutboxRelay).runOnce()).claimed).toBe(0);
  });

  test('atomicity: a rolled-back transaction publishes nothing', async () => {
    const sql = memory();
    const pub = recorder();
    const app = await boot({ sql, publishers: { fn: pub.publish } });
    const outbox = app.get(Outbox);

    await sql`create table orders (id text primary key)`;
    const failing = sql.begin(async (tx) => {
      await tx`insert into orders (id) values ('o1')`;
      await outbox.add(tx, { topic: 'order.placed', payload: { id: 'o1' } });
      throw new Error('payment declined');
    });

    await expect(failing).rejects.toThrow('payment declined');
    // A savepoint rolled back on its own takes its messages with it, too.
    await sql.begin(async (tx) => {
      await tx
        .savepoint(async (sp) => {
          await outbox.add(sp, { topic: 'inner', payload: 1 });
          throw new Error('undo the savepoint');
        })
        .catch(() => {});
      await outbox.add(tx, { topic: 'outer', payload: 2 });
    });
    expect(await app.get(OutboxRelay).runOnce()).toMatchObject({ claimed: 1, published: 1 });
    expect(pub.seen.map((m) => m.topic)).toEqual(['outer']);
    expect(await sql`select count(*) as c from orders`).toEqual([{ c: 0 }]);
  });

  test('add() refuses the pool, bad messages, and both availableAt and delay', async () => {
    const sql = memory();
    const app = await boot({ sql });
    const outbox = app.get(Outbox);

    await expect(outbox.add(sql, { topic: 't', payload: 1 })).rejects.toBeInstanceOf(
      OutboxTransactionRequiredError,
    );
    await sql.begin(async (tx) => {
      await expect(outbox.add(tx, { topic: '', payload: 1 })).rejects.toThrow(/topic/);
      await expect(outbox.add(tx, { topic: 't', payload: undefined })).rejects.toThrow(/JSON/);
      await expect(
        outbox.add(tx, { topic: 't', payload: 1, headers: { n: 1 as unknown as string } }),
      ).rejects.toThrow(/headers/);
      await expect(
        outbox.add(tx, { topic: 't', payload: 1, delay: 10, availableAt: Date.now() }),
      ).rejects.toThrow(/not both/);
      expect(await outbox.add(tx, [])).toEqual([]);
    });
  });

  test('delay and availableAt hold a message back until due', async () => {
    const sql = memory();
    const pub = recorder();
    const app = await boot({ sql, publishers: { fn: pub.publish } });
    const outbox = app.get(Outbox);

    await outbox.transaction(async (tx) => {
      await outbox.add(tx, [
        { topic: 'later', payload: 1, delay: 150 },
        { topic: 'future', payload: 2, availableAt: new Date(Date.now() + 60_000) },
        { topic: 'now', payload: 3 },
      ]);
    });
    const relay = app.get(OutboxRelay);

    expect((await relay.runOnce()).published).toBe(1);
    await Bun.sleep(200);
    expect((await relay.runOnce()).published).toBe(1);
    expect(pub.seen.map((m) => m.topic)).toEqual(['now', 'later']);
    expect(await app.get(Outbox).stats()).toMatchObject({ pending: 1, ready: 0, dead: 0 });
  });
});

describe('per-key ordering', () => {
  test('one message per key at a time, in commit order; keyless ones go freely', async () => {
    const sql = memory();
    const pub = recorder();
    const app = await boot({ sql, publishers: { fn: pub.publish } });
    const outbox = app.get(Outbox);

    for (let i = 0; i < 3; i++)
      await outbox.transaction((tx) =>
        outbox.add(tx, [
          { topic: 'a', key: 'A', payload: i },
          { topic: 'b', key: 'B', payload: i },
          { topic: 'free', payload: i },
        ]),
      );

    const relay = app.get(OutboxRelay);

    // Round 1: the head of A and of B, and every keyless message.
    expect((await relay.runOnce()).claimed).toBe(5);
    expect((await relay.runOnce()).claimed).toBe(2);
    expect((await relay.runOnce()).claimed).toBe(2);
    expect((await relay.runOnce()).claimed).toBe(0);
    const order = (k: string) => pub.seen.filter((m) => m.key === k).map((m) => m.payload);

    expect(order('A')).toEqual([0, 1, 2]);
    expect(order('B')).toEqual([0, 1, 2]);
  });

  test('a failing head blocks its key until it succeeds; a dead head releases it', async () => {
    const sql = memory();
    let failHead = 2;
    const pub = recorder((m) => {
      if (m.payload === 'head' && failHead-- > 0) throw new Error('down');

      if (m.payload === 'poison') throw new NonRetryableMessageError('bad payload');
    });
    const app = await boot({
      sql,
      publishers: { fn: pub.publish },
      retry: { backoff: { delay: 1, jitter: 'none' } },
    });
    const outbox = app.get(Outbox);

    await outbox.transaction((tx) =>
      outbox.add(tx, [
        { topic: 't', key: 'K', payload: 'head' },
        { topic: 't', key: 'K', payload: 'next' },
        { topic: 't', key: 'P', payload: 'poison' },
        { topic: 't', key: 'P', payload: 'after-poison' },
      ]),
    );
    const relay = app.get(OutboxRelay);

    for (let i = 0; i < 6; i++) {
      await relay.runOnce();
      await Bun.sleep(5);
    }

    const order = (k: string) => pub.seen.filter((m) => m.key === k).map((m) => m.payload);

    expect(order('K')).toEqual(['head', 'head', 'head', 'next']);
    expect(order('P')).toEqual(['poison', 'after-poison']);
  });
});

describe('retries, backoff and dead letters', () => {
  test('backoff grows per attempt, then the message is dead-lettered as exhausted', async () => {
    const sql = memory();
    const events: OutboxEvent[] = [];
    const pub = recorder(() => {
      throw new Error('broker down');
    });
    const app = await boot({
      sql,
      publishers: { fn: pub.publish },
      retry: { attempts: 3, backoff: { delay: 40, factor: 2, jitter: 'none' } },
      onEvent: (e) => events.push(e),
    });
    const outbox = app.get(Outbox);
    const [id] = await outbox.transaction((tx) => outbox.add(tx, { topic: 't', payload: 1 }));
    const relay = app.get(OutboxRelay);

    expect((await relay.runOnce()).retried).toBe(1);
    expect((await relay.runOnce()).claimed).toBe(0); // backing off 40ms
    await Bun.sleep(60);
    expect((await relay.runOnce()).retried).toBe(1);
    await Bun.sleep(30);
    expect((await relay.runOnce()).claimed).toBe(0); // backing off 80ms
    await Bun.sleep(70);
    expect((await relay.runOnce()).deadLettered).toBe(1);
    expect(events.map((e) => e.type)).toEqual([
      'retry-scheduled',
      'retry-scheduled',
      'dead-lettered',
    ]);
    expect(events.slice(0, 2).map((e) => (e as { delayMs: number }).delayMs)).toEqual([40, 80]);
    expect(events[2]).toMatchObject({ type: 'dead-lettered', reason: 'exhausted', attempt: 3 });
    expect(pub.seen.map((m) => m.attempt)).toEqual([1, 2, 3]);

    const dead = app.get(OutboxDeadLetters);
    const [letter] = await dead.list();

    expect(letter).toMatchObject({
      id,
      attempts: 3,
      reason: 'exhausted',
      lastError: 'Error: broker down',
    });
    expect(await outbox.stats()).toMatchObject({ pending: 0, dead: 1 });
    await expect(dead.requeue({})).rejects.toThrow(/all: true/);
    expect(await dead.requeue(id!)).toBe(1);
    expect(await outbox.stats()).toMatchObject({ pending: 1, ready: 1, dead: 0 });
    await relay.runOnce();
    expect(pub.seen.at(-1)).toMatchObject({ id, attempt: 1 });
    expect(await dead.purge({ all: true })).toBe(0);
    expect(await dead.purge({ topic: 't' })).toBe(0);
  });

  test('NonRetryableMessageError and retryIf dead-letter at once as rejected', async () => {
    const sql = memory();
    const app = await boot({
      sql,
      publishers: {
        fn: (m) => {
          throw m.payload === 'refuse' ? new NonRetryableMessageError('no') : new TypeError('bad');
        },
      },
      retry: { retryIf: (error) => !(error instanceof TypeError) },
    });
    const outbox = app.get(Outbox);

    await outbox.transaction((tx) =>
      outbox.add(tx, [
        { topic: 't', payload: 'refuse' },
        { topic: 't', payload: 'type' },
      ]),
    );
    expect((await app.get(OutboxRelay).runOnce()).deadLettered).toBe(2);
    const letters = await app.get(OutboxDeadLetters).list({ topic: 't' });

    expect(letters.map((l) => l.reason)).toEqual(['rejected', 'rejected']);
    expect(await app.get(OutboxDeadLetters).purge(letters.map((l) => l.id))).toBe(2);
  });

  test('a publish past publishTimeout fails the attempt and aborts its signal', async () => {
    const sql = memory();
    let aborted: unknown;
    const app = await boot({
      sql,
      relay: { enabled: false, publishTimeout: 50, lease: 1000 },
      retry: { backoff: { delay: 1, jitter: 'none' } },
      publishers: {
        fn: (_m, { signal }) =>
          new Promise((_, reject) =>
            signal.addEventListener('abort', () => {
              aborted = signal.reason;
              reject(signal.reason as Error);
            }),
          ),
      },
    });
    const outbox = app.get(Outbox);

    await outbox.transaction((tx) => outbox.add(tx, { topic: 't', payload: 1 }));
    expect((await app.get(OutboxRelay).runOnce()).retried).toBe(1);
    expect((aborted as Error).name).toBe('OutboxPublishTimeoutError');
  });
});

describe('crash mid-publish', () => {
  test('a relay that dies holding a lease: the message is redelivered after the lease, and its late writes are fenced', async () => {
    const sql = memory();
    const pub = recorder();
    const app = await boot({
      sql,
      publishers: { fn: pub.publish },
      relay: { enabled: false, lease: 100 },
    });
    const outbox = app.get(Outbox);

    await outbox.transaction((tx) => outbox.add(tx, { topic: 't', payload: 1 }));
    const store = app.get(OutboxStore);
    // The "crashed" relay claimed it and never finished.
    const [claimed] = await store.claim(10, 100, 'crashed-relay');

    expect(claimed).toBeDefined();
    const relay = app.get(OutboxRelay);

    expect((await relay.runOnce()).claimed).toBe(0);
    await Bun.sleep(130);
    expect(await relay.runOnce()).toMatchObject({ claimed: 1, published: 1 });
    expect(pub.seen[0]!.attempt).toBe(2); // the crashed attempt counts
    // The crashed relay wakes up and tries to record its outcome: refused.
    expect(await store.complete(Number(claimed!.seq), 'crashed-relay', false)).toBe(false);
    expect(
      await store.fail(Number(claimed!.seq), 'crashed-relay', {
        dead: true,
        reason: 'exhausted',
        delayMs: 0,
        error: 'x',
      }),
    ).toBe(false);
    expect((await rows(sql))[0]!.status).toBe('published');
  });

  test('a relay paused past its lease: another publishes again, and the late ack is fenced (lease-lost)', async () => {
    const sql = memory();
    const published: string[] = [];
    const leaseLost: OutboxEvent[] = [];
    let b: Application | undefined;
    const options = (name: string): OutboxModuleOptions => ({
      sql,
      relay: { enabled: false, lease: 1000 },
      onEvent: (e) => e.type === 'lease-lost' && leaseLost.push(e),
      publishers: {
        fn: async () => {
          published.push(name);

          if (name === 'a') {
            // A pause (GC, a hung socket) long enough for the lease to run out...
            await sql`update bunavel_outbox_messages set locked_until = 0`;
            // ...and for relay B to take the message over and publish it.
            expect((await b!.get(OutboxRelay).runOnce()).published).toBe(1);
          }
        },
      },
    });
    const a = await boot(options('a'));

    b = await boot(options('b'));
    const outbox = a.get(Outbox);

    await outbox.transaction((tx) => outbox.add(tx, { topic: 't', payload: 1 }));
    expect(await a.get(OutboxRelay).runOnce()).toMatchObject({
      claimed: 1,
      published: 0,
      leaseLost: 1,
    });
    expect(published).toEqual(['a', 'b']); // at-least-once: published twice, recorded once
    expect(leaseLost).toHaveLength(1);
    expect((await rows(sql)).map((r) => r.status)).toEqual(['published']);
  });

  test('a handler slower than publishTimeout is retried, and its inbox makes the retry a no-op', async () => {
    const sql = memory();
    const handled: unknown[] = [];
    let slow = true;

    class Consumer {
      @OnOutboxMessage('order.placed', { consumer: 'emails' })
      async send(payload: unknown) {
        handled.push(payload);

        if (slow) {
          slow = false;
          await Bun.sleep(80); // past publishTimeout: the attempt fails, the work completes
        }
      }
    }
    const app = await boot(
      {
        sql,
        relay: { enabled: false, lease: 1000, publishTimeout: 30 },
        retry: { backoff: { delay: 1, jitter: 'none' } },
      },
      [Consumer],
    );
    const outbox = app.get(Outbox);

    await outbox.transaction((tx) => outbox.add(tx, { topic: 'order.placed', payload: { id: 1 } }));
    const relay = app.get(OutboxRelay);

    expect((await relay.runOnce()).retried).toBe(1);
    await Bun.sleep(150);
    expect((await relay.runOnce()).published).toBe(1);
    expect(handled).toEqual([{ id: 1 }]);
  });
});

describe('inbox (idempotent consumer)', () => {
  test('processInTransaction runs once per id and consumer, and rolls back with the work', async () => {
    const sql = memory();
    const app = await boot({ sql });
    const inbox = app.get(OutboxInbox);

    await sql`create table credits (id integer primary key autoincrement, amount integer)`;
    const credit = (id: string, consumer = 'billing') =>
      sql.begin((tx) =>
        inbox.processInTransaction(tx, consumer, id, async (t) => {
          await t`insert into credits (amount) values (10)`;

          return 'credited';
        }),
      );

    expect(await credit('m1')).toEqual({ duplicate: false, result: 'credited' });
    expect(await credit('m1')).toEqual({ duplicate: true });
    expect(await credit('m1', 'audit')).toEqual({ duplicate: false, result: 'credited' });
    // A failed transaction leaves no record, so the redelivery runs.
    await expect(
      sql.begin((tx) =>
        inbox.processInTransaction(tx, 'billing', 'm2', async () => {
          throw new Error('boom');
        }),
      ),
    ).rejects.toThrow('boom');
    expect(await credit('m2')).toEqual({ duplicate: false, result: 'credited' });
    expect(await sql`select count(*) as c from credits`).toEqual([{ c: 3 }]);
    await expect(inbox.processInTransaction(sql, 'billing', 'm3', () => 1)).rejects.toBeInstanceOf(
      OutboxTransactionRequiredError,
    );
  });

  test('process() skips recorded ids; prune() forgets old records', async () => {
    const sql = memory();
    const app = await boot({ sql });
    const inbox = app.get(OutboxInbox);
    let runs = 0;

    expect(await inbox.process('mailer', 'x', () => ++runs)).toEqual({
      duplicate: false,
      result: 1,
    });
    expect(await inbox.process('mailer', 'x', () => ++runs)).toEqual({ duplicate: true });
    await expect(
      inbox.process('mailer', 'y', () => Promise.reject(new Error('smtp'))),
    ).rejects.toThrow();
    expect(await inbox.has('mailer', 'y')).toBe(false);
    await Bun.sleep(20);
    expect(await inbox.prune(10)).toBe(1);
    expect(await inbox.has('mailer', 'x')).toBe(false);
  });

  test('@OnOutboxMessage: a retry runs only the handlers that failed', async () => {
    const sql = memory();
    const calls: string[] = [];
    let failBilling = true;

    class Handlers {
      @OnOutboxMessage('order.placed', { consumer: 'email' })
      email() {
        calls.push('email');
      }

      @OnOutboxMessage('order.placed', { consumer: 'billing' })
      async billing(payload: { amount: number }, ctx: OutboxHandlerContext<{ amount: number }>) {
        calls.push(`billing#${ctx.attempt}`);

        // Fails before its transaction: Bun's SQLite client has one connection, so other
        // handlers' statements would run inside an open transaction (and roll back with it).
        if (failBilling) {
          failBilling = false;
          throw new Error('ledger locked');
        }

        await sql.begin((tx) =>
          ctx.processInTransaction(tx, async () => {
            expect(payload.amount).toBe(5);
          }),
        );
      }

      @OnOutboxMessage('order.placed', { consumer: 'metrics', inbox: false })
      metrics() {
        calls.push('metrics');
      }
    }
    const app = await boot({ sql, retry: { backoff: { delay: 1, jitter: 'none' } } }, [Handlers]);
    const outbox = app.get(Outbox);

    await outbox.transaction((tx) =>
      outbox.add(tx, { topic: 'order.placed', payload: { amount: 5 } }),
    );
    const relay = app.get(OutboxRelay);

    expect((await relay.runOnce()).retried).toBe(1);
    await Bun.sleep(5);
    expect((await relay.runOnce()).published).toBe(1);
    expect(calls.sort()).toEqual(['billing#1', 'billing#2', 'email', 'metrics', 'metrics']);
  });

  test('a topic with no handler and no publisher is retried, not dead-lettered', async () => {
    const sql = memory();
    const app = await boot({ sql, retry: { backoff: { delay: 1, jitter: 'none' } } });
    const outbox = app.get(Outbox);

    await outbox.transaction((tx) => outbox.add(tx, { topic: 'nobody', payload: 1 }));
    const relay = app.get(OutboxRelay);

    expect((await relay.runOnce()).retried).toBe(1);
    const [row] = await rows(sql);

    expect(row).toMatchObject({ status: 'pending' });
  });

  test('duplicate consumer names on one topic fail boot', async () => {
    class A {
      @OnOutboxMessage('t', { consumer: 'same' })
      a() {}
    }
    class B {
      @OnOutboxMessage('t', { consumer: 'same' })
      b() {}
    }
    await expect(boot({ sql: memory() }, [A, B])).rejects.toThrow(/consumer "same"/);
    expect(() => OnOutboxMessage('t', { consumer: '' })).toThrow(/consumer/);
  });
});

describe('graceful shutdown', () => {
  test('stops claiming, finishes publishes in flight, hands back the rest', async () => {
    const sql = memory();
    const started: unknown[] = [];
    const finished: unknown[] = [];
    const app = await boot({
      sql,
      relay: { enabled: true, pollInterval: 20, concurrency: 1, batchSize: 10 },
      publishers: {
        fn: async (m) => {
          started.push(m.payload);
          await Bun.sleep(150);
          finished.push(m.payload);
        },
      },
    });
    const outbox = app.get(Outbox);

    await outbox.transaction((tx) =>
      outbox.add(
        tx,
        [1, 2, 3, 4].map((n) => ({ topic: 't', payload: n })),
      ),
    );

    while (started.length === 0) await Bun.sleep(5);

    await app.close();
    apps.length = 0;
    expect(started).toEqual([1]);
    expect(finished).toEqual([1]);
    const after = await rows(sql);

    expect(after.map((r) => r.status)).toEqual(['published', 'pending', 'pending', 'pending']);
    // Handed back: no lease, and the claim's attempt refunded.
    expect(after.slice(1).every((r) => r.locked_by === null && r.attempts === 0)).toBe(true);
  });

  test('a publish aborted at shutdownTimeout is handed back uncharged, even on its last attempt', async () => {
    const sql = memory();
    const signals: AbortSignal[] = [];
    const events: string[] = [];
    const app = await boot({
      sql,
      retry: { attempts: 1 },
      onEvent: (e) => events.push(e.type),
      relay: { enabled: true, pollInterval: 20, shutdownTimeout: 50, lease: 5000 },
      publishers: {
        fn: (_m, ctx) => {
          signals.push(ctx.signal);

          return new Promise((_, reject) =>
            ctx.signal.addEventListener('abort', () => reject(ctx.signal.reason as Error)),
          );
        },
      },
    });
    const outbox = app.get(Outbox);

    await outbox.transaction((tx) => outbox.add(tx, { topic: 't', payload: 1 }));

    while (signals.length === 0) await Bun.sleep(5);

    const t0 = performance.now();

    await app.close();
    apps.length = 0;
    expect(performance.now() - t0).toBeLessThan(2000);
    expect(signals[0]!.aborted).toBe(true);
    const [row] = await rows(sql);

    expect(row).toMatchObject({ status: 'pending', attempts: 0, locked_by: null });
    expect(events).toEqual([]);
  });
});

describe('publishers', () => {
  test('eventsPublisher emits on the EventEmitter; a listener error retries', async () => {
    const sql = memory();
    const got: unknown[] = [];
    let fail = true;

    class Listener {
      @OnEvent('user.created', { suppressErrors: false })
      on(payload: unknown) {
        got.push(payload);

        if (fail) {
          fail = false;
          throw new Error('listener failed');
        }
      }
    }
    const app = await boot(
      {
        sql,
        publishers: { events: eventsPublisher() },
        retry: { backoff: { delay: 1, jitter: 'none' } },
      },
      [Listener],
      [EventsModule.forRoot()],
    );
    const outbox = app.get(Outbox);

    await outbox.transaction((tx) => outbox.add(tx, { topic: 'user.created', payload: { id: 7 } }));
    const relay = app.get(OutboxRelay);

    expect((await relay.runOnce()).retried).toBe(1);
    await Bun.sleep(5);
    expect((await relay.runOnce()).published).toBe(1);
    expect(got).toEqual([{ id: 7 }, { id: 7 }]);
  });

  test('inngestPublisher sends the message id as the event id', async () => {
    const sql = memory();
    const app = await boot(
      { sql, publishers: { inngest: inngestPublisher() } },
      [],
      [InngestModule.forRoot({ id: 'outbox-test', path: null, isDev: true })],
    );
    const sent: unknown[] = [];
    const client = app.get(Inngest);

    client.send = ((payload: unknown) => {
      sent.push(payload);

      return Promise.resolve({ ids: ['x'] });
    }) as typeof client.send;
    const outbox = app.get(Outbox);
    const [id] = await outbox.transaction((tx) =>
      outbox.add(tx, { topic: 'app/user.signup', payload: { u: 1 } }),
    );

    await app.get(OutboxRelay).runOnce();
    expect(sent).toEqual([{ id, name: 'app/user.signup', data: { u: 1 }, ts: expect.any(Number) }]);
  });

  test('route picks between publishers; local is reserved; bad options fail at forRoot', async () => {
    const sql = memory();
    const a = recorder();
    const b = recorder();
    const app = await boot({
      sql,
      publishers: { a: a.publish, b: { publish: b.publish } },
      route: (m) => (m.topic.startsWith('a.') ? 'a' : 'b'),
    });
    const outbox = app.get(Outbox);

    await outbox.transaction((tx) =>
      outbox.add(tx, [
        { topic: 'a.one', payload: 1 },
        { topic: 'b.one', payload: 2 },
      ]),
    );
    await app.get(OutboxRelay).runOnce();
    expect(a.seen.map((m) => m.topic)).toEqual(['a.one']);
    expect(b.seen.map((m) => m.topic)).toEqual(['b.one']);
    expect(() => OutboxModule.forRoot({ publishers: { local: () => {} } })).toThrow(/reserved/);
    expect(() => OutboxModule.forRoot({ relay: { lease: 100, publishTimeout: 100 } })).toThrow(
      /at most 80%/,
    );
    expect(() => OutboxModule.forRoot({ table: 'bad-name' })).toThrow(/table/);
    expect(() => OutboxModule.forRoot({ retry: { attempts: 0 } })).toThrow(/attempts/);
  });
});

describe('schema, retention, leader election, concurrency', () => {
  test('ensureSchema: false checks the tables; outboxSchemaSql ships the DDL per dialect', async () => {
    const sql = memory();

    await expect(boot({ sql, ensureSchema: false })).rejects.toBeInstanceOf(OutboxSchemaError);
    apps.length = 0;
    await sql.unsafe(outboxSchemaSql('sqlite'));
    await boot({ sql, ensureSchema: false });

    for (const d of ['postgres', 'mysql', 'sqlite'] as const) {
      const ddl = outboxSchemaSql(d, { table: 'events_out', inboxTable: 'events_in' });

      expect(ddl).toContain('events_out');
      expect(ddl).toContain('events_in');
    }

    expect(outboxSchemaSql('postgres')).toContain('generated always as identity');
    expect(outboxSchemaSql('mysql')).toContain('bunavel_outbox_messages_keys');
  });

  test('migrateOutboxSchema creates the tables (repeatably) and outboxSchemaStatus reports them', async () => {
    const sql = memory();
    const before = await outboxSchemaStatus(sql);

    expect(before).toMatchObject({ dialect: 'sqlite', version: 0, latest: 1, upToDate: false });
    expect(before.tables.map((t) => [t.name, t.ok])).toEqual([
      ['bunavel_outbox_messages', false],
      ['bunavel_outbox_inbox', false],
    ]);
    expect(await migrateOutboxSchema(sql)).toEqual({
      dialect: 'sqlite',
      applied: [1],
      created: [],
      version: 1,
    });
    expect(await migrateOutboxSchema(sql)).toEqual({
      dialect: 'sqlite',
      applied: [],
      created: [],
      version: 1,
    });
    expect(await outboxSchemaStatus(sql)).toMatchObject({ version: 1, upToDate: true });
    expect(await outboxSchemaStatus(sql, { table: 'other_out' })).toMatchObject({
      upToDate: false,
    });
    // What the CLI created is what the module checks for.
    await boot({ sql, ensureSchema: false });
  });

  test('ensureSchema creates a table dropped after its version was recorded', async () => {
    const sql = memory();

    await migrateOutboxSchema(sql);
    await sql`drop table bunavel_outbox_messages`;
    expect(await outboxSchemaStatus(sql)).toMatchObject({ version: 1, upToDate: false });
    await boot({ sql });
    expect(await outboxSchemaStatus(sql)).toMatchObject({ version: 1, upToDate: true });
  });

  test('a schema without its version record fails the boot check; outboxSchemaSql records it', async () => {
    const sql = memory();

    // The tables alone, as a hand-written migration might create them.
    for (const statement of outboxSchemaSql('sqlite')
      .split(';\n')
      .filter((s) => s.startsWith('create')))
      await sql.unsafe(statement.replace(/;$/, ''));

    await expect(boot({ sql, ensureSchema: false })).rejects.toThrow(/schema version 0/);
    apps.length = 0;
    expect(outboxSchemaSql('postgres')).toMatch(
      /insert into "bunavel_outbox_messages_migrations".*on conflict \(version\) do nothing;$/,
    );
    expect(outboxSchemaSql('mysql')).toContain(
      'insert ignore into `bunavel_outbox_messages_migrations`',
    );
    // The version row's clock works on any SQLite (unixepoch('subsec') needs 3.42).
    expect(outboxSchemaSql('sqlite')).not.toContain('unixepoch');
    expect(outboxSchemaSql('sqlite')).toContain("julianday('now')");
    await sql.unsafe(outboxSchemaSql('sqlite'));
    expect(await outboxSchemaStatus(sql)).toMatchObject({ version: 1, upToDate: true });
    await boot({ sql, ensureSchema: false });
  });

  test('retention deletes published rows (or at once with published: 0)', async () => {
    const sql = memory();
    const app = await boot({ sql, publishers: { fn: () => {} }, retention: { published: 30 } });
    const outbox = app.get(Outbox);

    await outbox.transaction((tx) =>
      outbox.add(tx, [
        { topic: 't', payload: 1 },
        { topic: 't', payload: 2 },
      ]),
    );
    const relay = app.get(OutboxRelay);

    await relay.runOnce();
    expect(await relay.sweep()).toEqual({ published: 0, inbox: 0, keys: 0 });
    await Bun.sleep(50);
    expect(await relay.sweep()).toEqual({ published: 2, inbox: 0, keys: 0 });

    const sql2 = memory();
    const app2 = await boot({
      sql: sql2,
      publishers: { fn: () => {} },
      retention: { published: 0 },
    });
    const outbox2 = app2.get(Outbox);

    await outbox2.transaction((tx) => outbox2.add(tx, { topic: 't', payload: 1 }));
    await app2.get(OutboxRelay).runOnce();
    expect(await rows(sql2)).toHaveLength(0);
  });

  test('relay.leader: only the instance holding the lease relays', async () => {
    const sql = memory();
    const store = memoryLockStore();
    const pub = recorder();
    const options: OutboxModuleOptions = {
      sql,
      publishers: { fn: pub.publish },
      relay: { enabled: true, leader: true, pollInterval: 20 },
    };
    const locks = () => [LocksModule.forRoot({ store, ttl: 300, handoverGrace: 0, logger: quiet })];
    const a = await boot(options, [], locks());
    const b = await boot(options, [], locks());

    while (!a.get(OutboxRelay).active && !b.get(OutboxRelay).active) await Bun.sleep(5);

    expect([a, b].filter((x) => x.get(OutboxRelay).active)).toHaveLength(1);
    const outbox = a.get(Outbox);

    await outbox.transaction((tx) => outbox.add(tx, { topic: 't', payload: 1 }));

    while (pub.seen.length === 0) await Bun.sleep(5);

    // The leader leaves; the other takes over within ttl / 3.
    const leader = a.get(OutboxRelay).active ? a : b;
    const other = leader === a ? b : a;

    await leader.close();
    apps.splice(apps.indexOf(leader), 1);

    while (!other.get(OutboxRelay).active) await Bun.sleep(10);

    await other
      .get(Outbox)
      .transaction((tx) => other.get(Outbox).add(tx, { topic: 't', payload: 2 }));

    while (pub.seen.length < 2) await Bun.sleep(5);

    expect(pub.seen.map((m) => m.payload)).toEqual([1, 2]);
  });

  test('outbox.transaction() wakes the relay without waiting for the poll', async () => {
    const sql = memory();
    const pub = recorder();
    const app = await boot({
      sql,
      publishers: { fn: pub.publish },
      relay: { enabled: true, pollInterval: 60_000 },
    });

    await Bun.sleep(20); // the first (empty) round is done; the loop waits for 60 s
    const outbox = app.get(Outbox);
    const t0 = performance.now();

    await outbox.transaction((tx) => outbox.add(tx, { topic: 't', payload: 1 }));

    while (pub.seen.length === 0) await Bun.sleep(2);

    expect(performance.now() - t0).toBeLessThan(500);
  });

  test('relays in two processes on one SQLite file never publish a message twice', async () => {
    const path = join(tmp, 'outbox.db');
    const s1 = new SQL(`sqlite://${path}`);

    clients.push(s1);
    const counts = new Map<string, number>();
    const app = await boot({
      sql: s1,
      publishers: { fn: (m: OutboxMessage) => void counts.set(m.id, (counts.get(m.id) ?? 0) + 1) },
      relay: { enabled: false, batchSize: 7 },
    });
    const outbox = app.get(Outbox);

    await outbox.transaction((tx) =>
      outbox.add(
        tx,
        Array.from({ length: 120 }, (_, i) => ({
          topic: 't',
          key: i % 3 ? undefined : `k${i % 9}`,
          payload: i,
        })),
      ),
    );
    const child = Bun.spawn(['bun', `${import.meta.dir}/fixtures/outbox-sqlite-relay.ts`], {
      env: { ...process.env, OUTBOX_SQLITE_PATH: path },
      stdout: 'pipe',
      stderr: 'inherit',
    });

    for (let idle = 0; idle < 3;) {
      idle = (await app.get(OutboxRelay).runOnce()).claimed ? 0 : idle + 1;
      await Bun.sleep(1);
    }

    expect(await child.exited).toBe(0);
    const theirs: string[] = JSON.parse((await new Response(child.stdout).text()).trim());

    for (const id of theirs) counts.set(id, (counts.get(id) ?? 0) + 1);

    expect(counts.size).toBe(120);
    expect([...counts.values()].every((n) => n === 1)).toBe(true);
  }, 20_000);
});

describe('outboxCheck (health)', () => {
  test('reports the backlog, and is down past a limit', async () => {
    const sql = memory();
    const app = await boot(
      { sql, publishers: { fn: () => {} } },
      [],
      [HealthModule.forRoot({ logger: false })],
    );
    const health = app.get(HealthCheckService);
    const outbox = app.get(Outbox);

    await outbox.transaction((tx) =>
      outbox.add(tx, [
        { topic: 't', payload: 1 },
        { topic: 't', payload: 2 },
      ]),
    );
    const up = await health.check([outboxCheck()]);

    expect(up.status).toBe('ok');
    expect(up.info.outbox).toMatchObject({
      status: 'up',
      pending: 2,
      ready: 2,
      inFlight: 0,
      dead: 0,
    });
    expect(up.info.outbox?.oldestPendingAgeMs).toBeGreaterThanOrEqual(0);
    const down = await health.check([outboxCheck({ maxBacklog: 1, name: 'outbox-backlog' })]);

    expect(down.status).toBe('error');
    expect(down.error['outbox-backlog']).toMatchObject({
      status: 'down',
      pending: 2,
      message: 'backlog 2 > 1',
    });
    await Bun.sleep(30);
    const lag = await health.check([outboxCheck({ maxLagMs: 10, maxOldestPendingAgeMs: 10_000 })]);

    expect(lag.error.outbox?.message).toMatch(/^lag \d+ms > 10ms$/);
    await app.get(OutboxRelay).runOnce();
    expect((await health.check([outboxCheck({ maxBacklog: 0, maxDead: 0 })])).status).toBe('ok');
    expect(() => outboxCheck({ maxLagMs: -1 })).toThrow(/maxLagMs/);
  });
});
