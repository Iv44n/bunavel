import { afterAll, afterEach, describe, expect, test } from 'bun:test';
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SQL } from 'bun';
import {
  SqlWorkflowStore,
  Workflow,
  type WorkflowContext,
  type WorkflowRunner,
  type WorkflowsModuleOptions,
} from 'bunavel/workflows';
import { bootWorkflows, closeWorkflowApps } from './fixtures/workflows-helpers';

/*
 * What the store's single-statement writes must survive: long and 4-byte text (no column typed
 * short on the way in), an app transaction holding instance rows while journal writes run (no
 * lock cycle), and a row that can't be decoded (it fails only its own instance). Servers run when
 * TEST_PG_URL / TEST_MYSQL_URL are set.
 */
const dir = join(tmpdir(), `bunavel-wf-edges-${process.pid}-${Date.now()}`);
const BACKENDS = [
  ['SQLite', `sqlite://${dir}.sqlite`],
  ['Postgres', process.env.TEST_PG_URL],
  ['MySQL', process.env.TEST_MYSQL_URL],
  ['MariaDB', process.env.TEST_MARIADB_URL],
] as const;
const run = Bun.randomUUIDv7().replaceAll('-', '').slice(-8);
let seq = 0;
const clients: SQL[] = [];
const dropped: Array<{ url: string; prefix: string }> = [];
const TABLES = ['instances', 'journal', 'signals', 'waits', 'schedules', 'rate_limits', 'locks'];

afterEach(async () => {
  await closeWorkflowApps();

  while (clients.length) await clients.pop()!.close();

  for (const { url, prefix } of dropped.splice(0)) {
    const admin = new SQL(url);

    for (const t of [...TABLES, 'migrations'])
      await admin.unsafe(`drop table if exists ${prefix}${t}`);

    await admin.close();
  }
});
afterAll(() => {
  for (const s of ['', '-wal', '-shm']) rmSync(`${dir}.sqlite${s}`, { force: true });
});

/** Over 64 KB of text, with 4-byte characters (MySQL's utf8mb4) and a few kinds of quoting. */
const LONG = `${'😀'.repeat(20_000)}${'é'.repeat(20_000)}"\\'\n${'a'.repeat(70_000)}`;

@Workflow('long')
class Long implements WorkflowRunner<string, string> {
  async run(ctx: WorkflowContext, input: string) {
    const a = await ctx.step('a', () => input);
    // Two branches finishing together share a statement.
    const [b, c] = await Promise.all([ctx.step('b', () => `${a}b`), ctx.step('c', () => `${a}c`)]);
    const signal = await ctx.waitForSignal<string>('go');

    try {
      await ctx.step(
        'fails',
        async (step) => {
          await step.heartbeat({ note: input });
          throw new Error(input);
        },
        { retry: { attempts: 1 } },
      );
    } catch {}

    return `${b.length}:${c.length}:${signal === input}`;
  }
}

@Workflow('plain')
class Plain implements WorkflowRunner<void, number> {
  async run(ctx: WorkflowContext) {
    return ctx.step('s', () => 1);
  }
}

for (const [label, url] of BACKENDS)
  describe.skipIf(!url)(`workflow store edges on ${label}`, () => {
    const boot = async (providers: unknown[], options: WorkflowsModuleOptions = {}) => {
      const prefix = `wfe${run}_${++seq}_`;

      dropped.push({ url: url!, prefix });
      const sql = new SQL({ url: url!, max: 8 });

      clients.push(sql);
      const t = await bootWorkflows(providers as never, {
        store: { sql, tablePrefix: prefix },
        ...options,
      });

      return { ...t, sql, prefix, store: t.app.get(SqlWorkflowStore) };
    };

    test('long and 4-byte text survives the journal, signals and the output', async () => {
      const { client, worker, store } = await boot([Long]);
      const { id } = await client.start(Long, LONG);

      await worker.drain();
      await client.signal(id, 'go', LONG);
      await worker.drain();
      expect(await client.result(id)).toBe(`${LONG.length + 1}:${LONG.length + 1}:true`);
      const journal = await store.journal.load(id);
      const byName = new Map(journal.map((e) => [e.name, e]));

      expect(byName.get('a')!.result).toBe(LONG);
      expect(byName.get('b')!.result).toBe(`${LONG}b`);
      expect(byName.get('c')!.result).toBe(`${LONG}c`);
      expect(byName.get('signal:go')!.result).toBe(LONG);
      expect(byName.get('fails')!.error!.message).toBe(LONG);
      expect(byName.get('fails')!.progress).toEqual({ note: LONG });
    });

    test.skipIf(label === 'SQLite')(
      'an app transaction updating two running instances commits alongside journal writes',
      async () => {
        const { client, store, sql, prefix, clock } = await boot([Plain]);

        const lease = async () => {
          await client.start(Plain, undefined);
          const [r] = await store.claim({
            now: clock.now(),
            leaseMs: 30_000,
            max: 1,
            workflows: [{ name: 'plain', versions: [1] }],
          });

          return r!;
        };

        const pair = [await lease(), await lease()].sort((a, b) => (a.id < b.id ? -1 : 1));
        const lo = pair[0]!;
        const hi = pair[1]!;
        const entry = (result: string) => ({
          seq: 0,
          kind: 'step' as const,
          name: 's',
          state: 'done' as const,
          result,
          error: undefined,
          attempts: 1,
          wakeAt: undefined,
          progress: undefined,
          startedAt: 1,
          finishedAt: 1,
        });
        const app = new SQL({ url: url!, max: 1 });

        clients.push(app);
        const table = sql(`${prefix}instances`);
        let writes: Promise<unknown> | undefined;
        const t0 = performance.now();
        const outcome = await app.begin(async (tx) => {
          await tx`update ${table} set wakes = wakes + 1 where id = ${hi.id}`;
          writes = Promise.all([
            store.journal.write(lo.id, lo.lockedBy!, [entry('lo')]),
            store.journal.write(hi.id, hi.lockedBy!, [entry('hi')]),
          ]);
          await Bun.sleep(150);
          await tx`update ${table} set wakes = wakes + 1 where id = ${lo.id}`;

          return 'committed';
        });

        expect(outcome).toBe('committed');
        // No lock cycle to break: nothing waited for deadlock detection (Postgres: 1s).
        expect(performance.now() - t0).toBeLessThan(900);
        const written = (await writes) as Array<Array<{ result: unknown }>>;

        expect(written.map((w) => w[0]!.result)).toEqual(['lo', 'hi']);
      },
    );

    test.skipIf(label === 'SQLite')(
      'an app transaction updating two running instances commits alongside batched saves',
      async () => {
        const { client, store, sql, prefix, clock } = await boot([Plain]);

        const lease = async () => {
          await client.start(Plain, undefined);
          const [r] = await store.claim({
            now: clock.now(),
            leaseMs: 30_000,
            max: 1,
            workflows: [{ name: 'plain', versions: [1] }],
          });

          return r!;
        };

        const pair = [await lease(), await lease()].sort((a, b) => (a.id < b.id ? -1 : 1));
        const lo = pair[0]!;
        const hi = pair[1]!;
        const outcome = (wakes: number) => ({
          status: 'completed' as const,
          availableAt: null,
          wakesSeen: wakes,
          journal: [],
          keyedWaits: [],
          finishedAt: 9,
          waitsRows: false,
        });
        const app = new SQL({ url: url!, max: 1 });

        clients.push(app);
        const table = sql(`${prefix}instances`);
        let saves: Promise<boolean[]> | undefined;
        const t0 = performance.now();
        const result = await app.begin(async (tx) => {
          await tx`update ${table} set wakes = wakes + 1 where id = ${hi.id}`;
          saves = Promise.all([
            store.save(lo.lockedBy!, lo, outcome(lo.wakes), 9),
            store.save(hi.lockedBy!, hi, outcome(hi.wakes), 9),
          ]);
          await Bun.sleep(150);
          await tx`update ${table} set wakes = wakes + 1 where id = ${lo.id}`;

          return 'committed';
        });

        expect(result).toBe('committed');
        expect(performance.now() - t0).toBeLessThan(900);
        expect(await saves).toEqual([true, true]);
      },
    );

    // Tiny tables tempt MySQL to scan instead of looking rows up: the claim must still touch only
    // the rows it picked. Shapes: [instances, whether the first one isn't due].
    for (const [count, notDue] of [
      [2, false],
      [3, true],
    ] as const)
      test.skipIf(label === 'SQLite')(
        `a claim on a ${count}-row table skips rows an app transaction holds, without deadlock`,
        async () => {
          const { client, store, sql, prefix, clock } = await boot([Plain]);
          const ids: string[] = [];

          for (let i = 0; i < count; i++) ids.push((await client.start(Plain, undefined)).id);

          const table = sql(`${prefix}instances`);

          if (notDue) await sql`update ${table} set available_at = null where id = ${ids[0]!}`;

          const held = notDue ? [ids[0]!, ids.at(-1)!] : [ids.at(-1)!];
          const app = new SQL({ url: url!, max: 1 });

          clients.push(app);
          let claimed: unknown[] = [];
          let claimMs = 0;
          const t0 = performance.now();
          // The app holds rows (one the claim would pick), then touches the row the claim leased.
          const outcome = await app.begin(async (tx) => {
            for (const id of held) await tx`update ${table} set wakes = wakes + 1 where id = ${id}`;

            const c0 = performance.now();

            claimed = await store.claimWithJournals({
              now: clock.now(),
              leaseMs: 30_000,
              max: 5,
              workflows: [{ name: 'plain', versions: [1] }],
            });
            claimMs = performance.now() - c0;
            await tx`update ${table} set wakes = wakes + 1 where id = ${ids.at(-2)!}`;

            return 'committed';
          });

          expect(outcome).toBe('committed');
          expect(claimed).toHaveLength(1);
          expect(claimMs).toBeLessThan(500);
          expect(performance.now() - t0).toBeLessThan(900);
        },
      );

    test('an instance whose journal cannot be decoded fails alone; the rest run', async () => {
      const errors: string[] = [];
      const logger = { debug() {}, warn() {}, error: (m: string) => errors.push(m) };
      const { client, worker, sql, prefix, clock, events } = await boot([Plain], { logger });
      const bad = await client.start(Plain, undefined);

      // It ran before (so its journal is read at the claim), and left a row that doesn't decode.
      await sql`update ${sql(`${prefix}instances`)} set executions = 1 where id = ${bad.id}`;
      await sql`insert into ${sql(`${prefix}journal`)}
        (instance_id, seq, kind, name, state, result, attempts, started_at)
        values (${bad.id}, 0, 'step', 's', 'done', ${'{not json'}, 1, 1)`;
      const good = await client.start(Plain, undefined);

      await worker.drain();
      expect(await client.result(good.id)).toBe(1);
      expect((await client.getStatus(bad.id)).status).toBe('running');
      expect(errors.filter((m) => m.includes(bad.id))).toHaveLength(1);

      // Handed back for a lease's time; after a few tries it fails, saying why.
      for (let i = 0; i < 3; i++) {
        clock.advance('31s');
        await worker.drain();
      }

      const status = await client.getStatus(bad.id);

      expect(status.status).toBe('failed');
      expect(status.error?.message).toContain("can't be read");
      expect(events.some((e) => e.type === 'workflow.failed' && e.id === bad.id)).toBe(true);
      expect(errors.filter((m) => m.includes(bad.id))).toHaveLength(3);
    });
  });

describe('workflow replay after a thrown run()', () => {
  // The branch with K steps is still resolving journaled answers when the other branch's failure
  // ends run(): on the replay that resumes the compensations its next step must halt quietly.
  for (const K of [2, 3, 4, 5, 6])
    test(`a sibling branch still replaying halts without the outside-ctx warning (K=${K})`, async () => {
      const warnings: string[] = [];
      let tries = 0;

      @Workflow('thrown')
      class Thrown implements WorkflowRunner<void, void> {
        async run(ctx: WorkflowContext) {
          const chain = (async () => {
            for (let i = 1; i < K; i++) await ctx.step(`a${i}`, () => i, { compensate: () => {} });

            await ctx.step(
              `a${K}`,
              async () => {
                await Bun.sleep(40);

                return K;
              },
              {
                compensate: () => {
                  if (++tries === 1) throw new Error('flaky');
                },
                retry: { attempts: 3, backoff: () => 1000 },
              },
            );
            await ctx.step('next', () => 0, { compensate: () => {} });
          })();
          const fails = ctx.step(
            'b',
            async () => {
              await Bun.sleep(10);
              throw new Error('boom');
            },
            { retry: { attempts: 1 } },
          );

          await Promise.all([chain, fails]);
        }
      }
      const logger = { debug() {}, warn: (m: string) => warnings.push(m), error() {} };
      const { client, worker } = await bootWorkflows([Thrown], { logger });
      const { id } = await client.start(Thrown, undefined);

      await worker.drain();
      await worker.drain({ advanceTimers: true });
      expect((await client.getStatus(id)).status).toBe('failed');
      expect(warnings).toEqual([]);
    });
});
