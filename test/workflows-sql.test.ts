import { afterAll, afterEach, describe, expect, test } from 'bun:test';
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SQL } from 'bun';
import { drizzle } from 'drizzle-orm/bun-sql';
import { DataSource } from 'typeorm';
import { PrismaPg } from '@prisma/adapter-pg';
import {
  ManualWorkflowClock,
  SqlWorkflowStore,
  Workflow,
  WorkflowSchemaError,
  WorkflowTransactionRequiredError,
  type WorkflowContext,
  type WorkflowRunner,
  type WorkflowsModuleOptions,
} from 'bunavel/workflows';
import { bootWorkflows, closeWorkflowApps } from './fixtures/workflows-helpers';

/*
 * Every SQL backend. SQLite runs in-process on a temp file; the servers run when their URL is set:
 *   TEST_PG_URL=postgres://postgres:pw@127.0.0.1:5432/test
 *   TEST_MYSQL_URL=mysql://root:pw@127.0.0.1:3306/test?sslmode=require
 *   TEST_MARIADB_URL=mariadb://root:pw@127.0.0.1:3307/test
 */
const dir = join(tmpdir(), `bunavel-wf-${process.pid}-${Date.now()}`);
const BACKENDS = [
  ['SQLite', `sqlite://${dir}-db.sqlite`],
  ['Postgres', process.env.TEST_PG_URL],
  ['MySQL', process.env.TEST_MYSQL_URL],
  ['MariaDB', process.env.TEST_MARIADB_URL],
] as const;

for (const [label, url] of BACKENDS.slice(1))
  if (process.env.TEST_REQUIRE_SERVICES && !url)
    throw new Error(
      `TEST_${label === 'Postgres' ? 'PG' : label.toUpperCase()}_URL is required when TEST_REQUIRE_SERVICES is set`,
    );

const run = Bun.randomUUIDv7().replaceAll('-', '').slice(-8);
let seq = 0;
const clients: SQL[] = [];
const prefixes: Array<{ url: string; prefix: string }> = [];
const TABLES = [
  'instances',
  'journal',
  'signals',
  'waits',
  'schedules',
  'rate_limits',
  'locks',
  'migrations',
];

afterEach(async () => {
  await closeWorkflowApps();

  while (clients.length) await clients.pop()!.close();

  for (const { url, prefix } of prefixes.splice(0)) {
    const admin = new SQL(url);

    for (const t of TABLES) await admin.unsafe(`drop table if exists ${prefix}${t}`);

    await admin.close();
  }
});
afterAll(async () => {
  while (clients.length) await clients.pop()!.close();

  rmSync(`${dir}-db.sqlite`, { force: true });
});

@Workflow('sql-basic')
class Basic implements WorkflowRunner<{ n: number }, number> {
  async run(ctx: WorkflowContext, input: { n: number }) {
    const a = await ctx.step('double', () => input.n * 2);

    await ctx.sleep('nap', '1m');
    const s = await ctx.waitForSignal<number>('add');
    const [b, c] = await Promise.all([ctx.step('p1', () => a + 1), ctx.step('p2', () => a + 2)]);

    return b + c + (s ?? 0);
  }
}

for (const [label, url] of BACKENDS)
  describe.skipIf(!url)(`workflows on ${label}`, () => {
    const client = () => {
      const sql = new SQL({ url: url!, max: 4 });

      clients.push(sql);

      return sql;
    };

    const store = (
      extra: Partial<Exclude<WorkflowsModuleOptions['store'], 'memory' | undefined>> = {},
    ) => {
      const prefix = `wf${run}_${++seq}_`;

      prefixes.push({ url: url!, prefix });

      return { sql: client(), tablePrefix: prefix, ...extra };
    };

    const boot = (providers: unknown[], options: WorkflowsModuleOptions) =>
      bootWorkflows(providers as never, options);

    test('migrates, runs steps, a sleep, a signal and parallel steps', async () => {
      const { client: wf, worker, clock } = await boot([Basic], { store: store() });
      const { id } = await wf.start(Basic, { n: 5 });

      await worker.drain();
      clock.advance('1m');
      await worker.drain();
      await wf.signal(id, 'add', 100);
      await worker.drain();
      expect(await wf.result(id)).toBe(11 + 12 + 100);
      const s = await wf.getStatus(id, { journal: true });

      expect(s.journal!.map((e) => e.name)).toEqual(['double', 'nap', 'signal:add', 'p1', 'p2']);
    });

    test('state survives a restart: a new app on the same tables resumes the sleep', async () => {
      const shared = store();
      const clock = new ManualWorkflowClock();
      const first = await boot([Basic], { store: shared, clock });
      const { id } = await first.client.start(Basic, { n: 1 });

      await first.worker.drain();
      await first.app.close();
      const second = await boot([Basic], { store: { ...shared, sql: client() }, clock });

      clock.advance('1m');
      await second.worker.drain();
      await second.client.signal(id, 'add', 0);
      await second.worker.drain();
      expect(await second.client.result(id)).toBe(3 + 4);
    });

    test('a start in a rolled-back transaction never exists; a committed one runs', async () => {
      const opts = store();
      const { client: wf, worker } = await boot([Basic], { store: opts });
      const sql = opts.sql;

      await sql
        .begin(async (tx) => {
          await wf.start(Basic, { n: 1 }, { id: 'rolled-back', transaction: tx });
          throw new Error('rollback');
        })
        .catch(() => {});
      await sql.begin((tx) => wf.start(Basic, { n: 1 }, { id: 'committed', transaction: tx }));
      await worker.drain();
      await expect(wf.getStatus('rolled-back')).rejects.toThrow('no workflow instance');
      expect((await wf.getStatus('committed')).status).toBe('suspended');
      await expect(wf.start(Basic, { n: 1 }, { transaction: sql })).rejects.toBeInstanceOf(
        WorkflowTransactionRequiredError,
      );
      // Signals too.
      await sql
        .begin(async (tx) => {
          await wf.signal('committed', 'add', 1, { transaction: tx });
          throw new Error('rollback');
        })
        .catch(() => {});
      const [row] =
        await opts.sql`select count(*) as n from ${opts.sql(`${opts.tablePrefix}signals`)}`;

      expect(Number(row.n)).toBe(0);
    });

    if (label !== 'SQLite')
      test('Drizzle and TypeORM transactions carry the start; their bare clients are refused', async () => {
        const opts = store();
        const { client: wf } = await boot([Basic], { store: opts });
        const db = drizzle({ client: opts.sql });

        await db.transaction(async (tx) => {
          await wf.start(Basic, { n: 1 }, { id: 'drizzle', transaction: tx });
        });
        await expect(wf.start(Basic, { n: 1 }, { transaction: db })).rejects.toBeInstanceOf(
          WorkflowTransactionRequiredError,
        );
        const u = new URL(url!);
        const ds = new DataSource({
          type: label === 'Postgres' ? 'postgres' : 'mysql',
          host: u.hostname,
          port: Number(u.port),
          username: decodeURIComponent(u.username),
          password: decodeURIComponent(u.password),
          database: u.pathname.slice(1),
          ...(label === 'MySQL' ? { ssl: { rejectUnauthorized: false } } : {}),
        });

        await ds.initialize();

        try {
          await ds.transaction(async (manager) => {
            await wf.start(Basic, { n: 1 }, { id: 'typeorm', transaction: manager });
          });
          await ds
            .transaction(async (manager) => {
              await wf.start(Basic, { n: 1 }, { id: 'typeorm-rolled-back', transaction: manager });
              throw new Error('rollback');
            })
            .catch(() => {});
          await expect(
            wf.start(Basic, { n: 1 }, { transaction: ds.manager }),
          ).rejects.toBeInstanceOf(WorkflowTransactionRequiredError);
        } finally {
          await ds.destroy();
        }

        expect((await wf.getStatus('drizzle')).status).toBe('pending');
        expect((await wf.getStatus('typeorm')).status).toBe('pending');
        await expect(wf.getStatus('typeorm-rolled-back')).rejects.toThrow('no workflow instance');
      }, 30_000);

    if (label === 'Postgres')
      test('a Prisma interactive transaction carries the start', async () => {
        const { PrismaClient } = await import('./fixtures/prisma/client');
        const opts = store();
        const { client: wf } = await boot([Basic], { store: opts });
        const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url! }) });

        try {
          await prisma.$transaction(async (tx) => {
            await wf.start(Basic, { n: 1 }, { id: 'prisma', transaction: tx });
          });
          await prisma
            .$transaction(async (tx) => {
              await wf.start(Basic, { n: 1 }, { id: 'prisma-rolled-back', transaction: tx });
              throw new Error('rollback');
            })
            .catch(() => {});
          await expect(wf.start(Basic, { n: 1 }, { transaction: prisma })).rejects.toBeInstanceOf(
            WorkflowTransactionRequiredError,
          );
        } finally {
          await prisma.$disconnect();
        }

        expect((await wf.getStatus('prisma')).status).toBe('pending');
        await expect(wf.getStatus('prisma-rolled-back')).rejects.toThrow('no workflow instance');
      }, 30_000);

    test('two workers: one takes over an instance whose lease expired', async () => {
      const shared = store();
      const clock = new ManualWorkflowClock();
      const ran: string[] = [];

      @Workflow('takeover')
      class Takeover implements WorkflowRunner<void, string> {
        async run(ctx: WorkflowContext) {
          await ctx.step('first', () => void ran.push('first'));

          return ctx.step('stuck', async () => {
            ran.push('stuck');

            // The first worker hangs here for good (it ignores its signal, like a dead process).
            if (ran.filter((r) => r === 'stuck').length === 1) await new Promise(() => {});

            return 'taken over';
          });
        }
      }
      const workerOpts = { autoStart: false, leaseDuration: '30s', shutdownTimeout: 50 } as const;
      const a = await boot([Takeover], { store: shared, clock, worker: workerOpts });
      const b = await boot([Takeover], {
        store: { ...shared, sql: client() },
        clock,
        worker: workerOpts,
      });
      const { id } = await a.client.start(Takeover, undefined);

      void a.worker.drain();

      while (!ran.includes('stuck')) await Bun.sleep(5);

      await b.worker.drain();
      expect(b.worker.busy).toBe(0);
      expect((await b.client.getStatus(id)).status).toBe('running'); // a still holds the lease
      clock.advance('31s');
      await b.worker.drain();
      expect(await b.client.result(id)).toBe('taken over');
      expect(ran).toEqual(['first', 'stuck', 'stuck']);
    });

    // SQLite: two connections in one process block each other (Bun runs SQLite statements
    // synchronously, so a busy wait stalls the thread holding the lock); across processes it works.
    test.skipIf(label === 'SQLite')('a concurrency limit holds across two workers', async () => {
      const shared = store();
      let running = 0;
      let peak = 0;

      @Workflow('shared-limit', { concurrency: { limit: 2 } })
      class SharedLimit implements WorkflowRunner<void, void> {
        async run(ctx: WorkflowContext) {
          await ctx.step('w', async () => {
            peak = Math.max(peak, ++running);
            await Bun.sleep(20);
            running--;
          });
        }
      }
      const workerOpts = { autoStart: false, concurrency: 5 } as const;
      const a = await boot([SharedLimit], { store: shared, worker: workerOpts });
      const b = await boot([SharedLimit], {
        store: { ...shared, sql: client() },
        worker: workerOpts,
      });

      for (let i = 0; i < 8; i++) await a.client.start(SharedLimit, undefined);

      await Promise.all([a.worker.drain(), b.worker.drain(), a.worker.drain(), b.worker.drain()]);
      await a.worker.drain();
      expect(peak).toBe(2);
      expect((await a.client.list({ status: 'completed' })).items).toHaveLength(8);
    });

    test('closing the app aborts running steps and hands the instance back', async () => {
      const shared = store();
      let aborted = false;
      let started = false;

      @Workflow('drained')
      class Drained implements WorkflowRunner<void, string> {
        async run(ctx: WorkflowContext) {
          return ctx.step(
            'long',
            ({ signal }) =>
              new Promise<string>((resolve, reject) => {
                if (aborted) return resolve('second run');

                started = true;
                signal.addEventListener('abort', () => {
                  aborted = true;
                  reject(signal.reason);
                });
              }),
          );
        }
      }
      const a = await boot([Drained], {
        store: shared,
        worker: { pollInterval: 10, shutdownTimeout: 1000 },
      });
      const { id } = await a.client.start(Drained, undefined);
      const hasStarted = () => started;

      while (!hasStarted()) await Bun.sleep(5);

      await a.app.close();
      expect(aborted).toBe(true);
      const b = await boot([Drained], { store: { ...shared, sql: client() } });
      const s = await b.client.getStatus(id, { journal: true });

      expect([s.status, s.journal!.length]).toEqual(['running', 0]); // not charged an attempt
      await b.worker.drain();
      expect(await b.client.result(id)).toBe('second run');
    });

    if (label === 'Postgres')
      test('LISTEN/NOTIFY wakes a worker in another app at once (no polling)', async () => {
        const shared = store();
        const worker = await boot([Basic], { store: shared, worker: { pollInterval: '1m' } });
        const api = await boot([Basic], {
          store: { ...shared, sql: client() },
          clock: worker.clock,
        });

        await Bun.sleep(50); // the worker's first round ran and it is now idle for a minute
        const t0 = performance.now();
        const { id } = await api.client.start(Basic, { n: 1 });

        while ((await api.client.getStatus(id)).status !== 'suspended') await Bun.sleep(5);

        expect(performance.now() - t0).toBeLessThan(2000);
      });

    test('rate limits, priority, keyed signals and a schedule', async () => {
      const order: string[] = [];

      @Workflow('sql-rated', { rateLimit: { max: 2, duration: '1m' } })
      class Rated implements WorkflowRunner<string, void> {
        async run(ctx: WorkflowContext, name: string) {
          await ctx.step('s', () => void order.push(name));
        }
      }
      @Workflow('sql-keyed')
      class Keyed implements WorkflowRunner<string, unknown> {
        async run(ctx: WorkflowContext, key: string) {
          return ctx.waitForSignal('paid', { key });
        }
      }
      const {
        client: wf,
        worker,
        clock,
      } = await boot([Rated, Keyed], {
        store: store(),
        worker: { autoStart: false, concurrency: 1 },
      });

      await wf.start(Rated, 'p9', { priority: 9 });
      await wf.start(Rated, 'p1', { priority: 1 });
      await wf.start(Rated, 'p5', { priority: 5 });
      await worker.drain();
      expect(order).toEqual(['p1', 'p5']);
      clock.advance('1m');
      await worker.drain();
      expect(order).toEqual(['p1', 'p5', 'p9']);

      const k = await wf.start(Keyed, 'order-7');

      await worker.drain();
      await wf.signal({ key: 'order-7' }, 'paid', { amount: 7 });
      await worker.drain();
      expect(await wf.result(k.id)).toEqual({ amount: 7 });

      await wf.schedules.upsert({
        id: 'sql-every',
        workflow: Rated,
        every: '1m',
        input: 'scheduled',
      });
      clock.advance('1m');
      await worker.drain();
      expect(order.at(-1)).toBe('scheduled');
      expect((await wf.schedules.get('sql-every'))?.fired).toBe(1);
    });

    if (label !== 'SQLite')
      test('a start in a transaction whose snapshot predates the existing row returns created: false', async () => {
        const opts = store();
        const { client: wf } = await boot([Basic], { store: opts });
        // Read before the transaction, not alongside it: with a query on this pool while the
        // other client's pool connected, the test intermittently hung with connections stuck in
        // the handshake (Bun 1.4.5).
        const [iso] =
          label === 'MariaDB'
            ? await opts.sql`show variables like 'innodb_snapshot_isolation'`
            : [undefined];
        const other = client();
        const created = opts.sql.begin(async (tx) => {
          if (label === 'Postgres') await tx`set transaction isolation level read committed`;

          await tx`select count(*) as n from ${tx(`${opts.tablePrefix}instances`)}`; // snapshot taken
          // Another connection starts the same id and commits.
          const { client: wf2 } = await boot([Basic], { store: { ...opts, sql: other } });

          expect((await wf2.start(Basic, { n: 1 }, { id: 'rr' })).created).toBe(true);

          return (await wf.start(Basic, { n: 1 }, { id: 'rr', transaction: tx })).created;
        });

        // MariaDB with innodb_snapshot_isolation (on by default since 11.6; older servers lack it)
        // refuses a write to a row changed after the transaction's snapshot: the app's
        // transaction fails, to be retried.
        if (String(iso?.Value).toUpperCase() === 'ON')
          await expect(created).rejects.toThrow('Record has changed');
        else expect(await created).toBe(false);
      });

    if (label !== 'SQLite')
      test('purge removes lock rows nobody holds', async () => {
        @Workflow('sql-locks')
        class Locks implements WorkflowRunner<string, unknown> {
          async run(ctx: WorkflowContext, key: string) {
            return ctx.waitForSignal('go', { key });
          }
        }
        const { client: wf, worker } = await boot([Locks], { store: store() });

        await wf.start(Locks, 'a');
        await worker.drain();
        await wf.signal({ key: 'a' }, 'go', 1);
        await worker.drain();
        expect((await wf.purge({ olderThan: '1d' })).locks).toBeGreaterThan(0);
        expect((await wf.purge({ olderThan: '1d' })).locks).toBe(0);
      });

    test('migrate: false checks the schema; migrationSql() creates it', async () => {
      const opts = store({ migrate: false });
      const missing = await boot([Basic], { store: opts }).catch((e) => e);

      expect(missing).toBeInstanceOf(WorkflowSchemaError);
      const dialect = label === 'SQLite' ? 'sqlite' : label === 'Postgres' ? 'postgres' : 'mysql';
      const ddl = SqlWorkflowStore.migrationSql(dialect, { tablePrefix: opts.tablePrefix });

      for (const statement of ddl
        .split(';\n')
        .map((s) => s.replace(/;$/, ''))
        .filter(Boolean))
        await opts.sql.unsafe(statement);

      const { client: wf, worker } = await boot([Basic], { store: { ...opts, sql: client() } });

      await wf.start(Basic, { n: 1 });
      await worker.drain();
      expect((await wf.list()).items[0]!.status).toBe('suspended');
    });
  });
