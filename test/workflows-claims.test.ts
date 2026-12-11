import { afterAll, afterEach, describe, expect, test } from 'bun:test';
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SQL } from 'bun';
import { SqlWorkflowStore, Workflow, type WorkflowContext } from 'bunavel/workflows';
import { bootWorkflows, closeWorkflowApps } from './fixtures/workflows-helpers';

/*
 * Claims across priorities: claim order, sleeping instances of many priorities (never walked),
 * and on MySQL / MariaDB (a statement per batch of priorities) filling from many priorities and
 * a claim failing part way.
 * Servers run when TEST_PG_URL / TEST_MYSQL_URL / TEST_MARIADB_URL are set.
 */
const dir = join(tmpdir(), `bunavel-wf-claims-${process.pid}-${Date.now()}`);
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

@Workflow('prio')
class Prio {
  async run(ctx: WorkflowContext) {
    return ctx.step('s', () => 1);
  }
}

@Workflow('prio-limited', { concurrency: { limit: 2 } })
class Limited {
  async run(ctx: WorkflowContext) {
    return ctx.step('s', () => 1);
  }
}

for (const [label, url] of BACKENDS)
  describe.skipIf(!url)(`workflow claims across priorities on ${label}`, () => {
    const boot = async () => {
      const prefix = `wfc${run}_${++seq}_`;

      dropped.push({ url: url!, prefix });
      const sql = new SQL({ url: url!, max: 8 });

      clients.push(sql);
      const t = await bootWorkflows([Prio, Limited], { store: { sql, tablePrefix: prefix } });
      const store = t.app.get(SqlWorkflowStore);
      const claim = (name: string, max: number) =>
        store.claim({
          now: t.clock.now(),
          leaseMs: 60_000,
          max,
          workflows: [
            name === 'prio'
              ? { name, versions: [1] }
              : { name, versions: [1], concurrency: { limit: 2 } },
          ],
        });

      /** Rows straight into the table: `[id, name, priority, available_at]`. */
      const insert = async (rows: Array<[string, string, number | null, number]>) => {
        const all = rows.map(([id, name, priority, available_at]) => ({
          id,
          name,
          version: 1,
          status: 'pending',
          input_hash: 'h',
          start_token: 't',
          priority,
          available_at,
          created_at: 1,
          updated_at: 1,
        }));

        for (let i = 0; i < all.length; i += 500)
          await sql`insert into ${sql(`${prefix}instances`)} ${sql(all.slice(i, i + 500))}`;
      };

      return { ...t, sql, prefix, store, claim, insert };
    };

    test('lowest priority value first, unset first of all; sleeping priorities are skipped', async () => {
      const { client, clock, claim, insert } = await boot();
      // Sleeping instances, each of its own priority, of this workflow and of another.
      const later = clock.now() + 86_400_000;

      await insert(
        Array.from({ length: 600 }, (_, i) => [`s${i}`, i % 2 ? 'prio' : 'other', 10 + i, later]),
      );
      const a = await client.start(Prio, undefined, { priority: 3 });
      const b = await client.start(Prio, undefined, { priority: 1 });
      const c = await client.start(Prio, undefined);
      const order: string[] = [];

      for (let i = 0; i < 3; i++) order.push(...(await claim('prio', 1)).map((r) => r.id));

      expect(order).toEqual([c.id, b.id, a.id]);
      const started = performance.now();

      expect(await claim('prio', 10)).toEqual([]);
      expect(await claim('prio-limited', 10)).toEqual([]);
      // Sleeping rows aren't stepped through one priority at a time.
      expect(performance.now() - started).toBeLessThan(500);

      for (const p of [5, 5, 2, 2, undefined])
        await client.start(Limited, undefined, { priority: p });

      const got = await claim('prio-limited', 10);

      expect(got.map((r) => r.priority ?? 0).sort()).toEqual([0, 2]);
    });

    test.skipIf(label !== 'MySQL' && label !== 'MariaDB')(
      'a claim fills from as many priorities as it has room for, lowest first',
      async () => {
        const { clock, claim, insert } = await boot();
        const now = clock.now();

        // One due instance at each of 40 priorities, and a sleeping one between them.
        await insert([
          ...Array.from({ length: 40 }, (_, i): [string, string, number, number] => [
            `p${String(i).padStart(2, '0')}`,
            'prio',
            2 + 2 * i,
            now - 1,
          ]),
          ['sleeping', 'prio', 3, now + 86_400_000],
        ]);
        const ids = (n: number, from = 0) =>
          Array.from({ length: n }, (_, i) => `p${String(from + i).padStart(2, '0')}`);

        expect((await claim('prio', 30)).map((r) => r.id).sort()).toEqual(ids(30));
        expect((await claim('prio', 30)).map((r) => r.id).sort()).toEqual(ids(10, 30));
      },
    );

    test.skipIf(label !== 'MySQL' && label !== 'MariaDB')(
      'a claim failing after an earlier priority leased hands those leases back',
      async () => {
        const { client, store, claim, sql, prefix } = await boot();
        const unset = await client.start(Prio, undefined);

        await client.start(Prio, undefined, { priority: 4 });
        // The unset priority's update commits; the step to the next priority fails.
        const statement = store.statement.bind(store);
        let calls = 0;

        store.statement = ((fn: never) => {
          if (++calls === 2) return Promise.reject(new Error('injected'));

          return statement(fn);
        }) as typeof store.statement;
        await expect(claim('prio', 10)).rejects.toThrow('injected');
        store.statement = statement;
        const [row] = await sql.unsafe(
          `select locked_by, locked_until from ${prefix}instances where id = '${unset.id}'`,
        );

        expect(row).toEqual({ locked_by: null, locked_until: null });
        expect((await claim('prio', 10)).length).toBe(2);
      },
    );
  });
