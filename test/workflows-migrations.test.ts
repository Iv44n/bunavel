import { afterAll, afterEach, describe, expect, test } from 'bun:test';
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SQL } from 'bun';
import {
  SqlWorkflowStore,
  Workflow,
  WorkflowSchemaError,
  type WorkflowContext,
  type WorkflowRunner,
} from 'bunavel/workflows';
import { bootWorkflows, closeWorkflowApps } from './fixtures/workflows-helpers';

/*
 * Upgrading tables made by an earlier version: schema v1 (no `locked_by` index) and v2 (no claim
 * index) to the latest, both with the script from `migrationSql({ from })` and with
 * `migrate: true` at boot. Servers run when TEST_PG_URL / TEST_MYSQL_URL / TEST_MARIADB_URL are set.
 */
const dir = join(tmpdir(), `bunavel-wf-mig-${process.pid}-${Date.now()}`);
const BACKENDS = [
  ['sqlite', `sqlite://${dir}.sqlite`],
  ['postgres', process.env.TEST_PG_URL],
  ['mysql', process.env.TEST_MYSQL_URL],
  ['mysql', process.env.TEST_MARIADB_URL],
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

@Workflow('mig')
class Mig implements WorkflowRunner<void, number> {
  async run(ctx: WorkflowContext) {
    return ctx.step('s', () => 1);
  }
}

const statements = (script: string) =>
  script
    .split(';\n')
    .map((s) => s.replace(/;$/, '').trim())
    .filter(Boolean);

for (const [dialect, url] of BACKENDS)
  describe.skipIf(!url)(`workflow schema upgrades on ${dialect}`, () => {
    /** Tables at schema `version`: today's script without the later migrations. */
    const at = async (version: 1 | 2) => {
      const prefix = `wfm${run}_${++seq}_`;

      dropped.push({ url: url!, prefix });
      const sql = new SQL({ url: url!, max: 4 });

      clients.push(sql);

      for (const s of statements(SqlWorkflowStore.migrationSql(dialect, { tablePrefix: prefix })))
        await sql.unsafe(s);

      const drop = (index: string) =>
        sql.unsafe(
          dialect === 'mysql'
            ? `drop index ${prefix}${index} on ${prefix}instances`
            : `drop index ${prefix}${index}`,
        );

      await drop('instances_claim_idx');

      if (dialect === 'mysql')
        await sql.unsafe(`alter table ${prefix}instances drop column claim_priority`);

      if (version === 1) await drop('instances_lock_idx');

      await sql.unsafe(`delete from ${prefix}migrations where version > ${version}`);

      return { sql, prefix };
    };

    const state = async (sql: SQL, prefix: string) => {
      const [v] = await sql.unsafe(`select max(version) as v from ${prefix}migrations`);

      const has = async (index: string) => {
        const name = `${prefix}${index}`;
        const lookup =
          dialect === 'postgres'
            ? `select 1 from pg_indexes where indexname = '${name}'`
            : dialect === 'mysql'
              ? `select 1 from information_schema.statistics where table_schema = database() and index_name = '${name}'`
              : `select 1 from sqlite_master where type = 'index' and name = '${name}'`;

        return (await sql.unsafe(lookup)).length > 0;
      };

      return {
        version: Number(v.v),
        lock: await has('instances_lock_idx'),
        claim: await has('instances_claim_idx'),
      };
    };

    const latest = { version: 3, lock: true, claim: true };

    test('migrationSql({ from: 1 }) upgrades v1 tables to the latest, and again changes nothing', async () => {
      const { sql, prefix } = await at(1);

      expect(await state(sql, prefix)).toEqual({ version: 1, lock: false, claim: false });
      const script = SqlWorkflowStore.migrationSql(dialect, { tablePrefix: prefix, from: 1 });

      for (const s of statements(script)) await sql.unsafe(s);

      expect(await state(sql, prefix)).toEqual(latest);
      // Nothing left to apply from the current version.
      expect(SqlWorkflowStore.migrationSql(dialect, { tablePrefix: prefix, from: 3 })).toBe('');
    });

    test('migrationSql({ from: 2 }) indexes the instances v2 tables hold, in claim order', async () => {
      const { sql, prefix } = await at(2);

      expect(await state(sql, prefix)).toEqual({ version: 2, lock: true, claim: false });
      // [id, priority, available_at]: unset priority first, then by due time.
      const rows = [
        ['c', 2, 1],
        ['b', null, 9],
        ['a', null, 5],
        ['done', null, null],
      ] as const;

      for (const [id, priority, available] of rows)
        await sql.unsafe(`insert into ${prefix}instances (id, name, version, status, input_hash,
            start_token, priority, available_at, created_at, updated_at)
          values ('${id}', 'mig', 1, 'pending', 'h', 't', ${priority}, ${available}, 1, 1)`);

      const script = SqlWorkflowStore.migrationSql(dialect, { tablePrefix: prefix, from: 2 });

      for (const s of statements(script)) await sql.unsafe(s);

      expect(await state(sql, prefix)).toEqual(latest);
      const { app, clock } = await bootWorkflows([Mig], {
        store: { sql, tablePrefix: prefix, migrate: false },
      });
      const store = app.get(SqlWorkflowStore);
      const claimed: string[] = [];

      for (let i = 0; i < 4; i++) {
        const got = await store.claim({
          now: clock.now(),
          leaseMs: 60_000,
          max: 1,
          workflows: [{ name: 'mig', versions: [1] }],
        });

        claimed.push(...got.map((c) => c.id));
      }

      expect(claimed).toEqual(['a', 'b', 'c']);
    });

    test.skipIf(dialect !== 'mysql')(
      'migrate: true finishes a v3 cut short after its column',
      async () => {
        const { sql, prefix } = await at(2);

        // MySQL commits each DDL statement: the column is there, the index and version row aren't.
        await sql.unsafe(`alter table ${prefix}instances add column claim_priority int
        as (if(available_at is null, null, coalesce(priority, 0))) virtual`);
        await bootWorkflows([Mig], { store: { sql, tablePrefix: prefix, migrate: true } });
        expect(await state(sql, prefix)).toEqual(latest);
      },
    );

    test('migrate: false names the version to upgrade from; migrate: true upgrades', async () => {
      const { sql, prefix } = await at(1);
      const refused = await bootWorkflows([Mig], {
        store: { sql, tablePrefix: prefix, migrate: false },
      }).then(
        () => undefined,
        (error: unknown) => error,
      );

      expect(refused).toBeInstanceOf(WorkflowSchemaError);
      expect((refused as Error).message).toContain('{ from: 1 }');
      await closeWorkflowApps();
      const { client, worker } = await bootWorkflows([Mig], {
        store: { sql, tablePrefix: prefix, migrate: true },
      });

      expect(await state(sql, prefix)).toEqual(latest);
      const { id } = await client.start(Mig, undefined);

      await worker.drain();
      expect(await client.result(id)).toBe(1);
    });
  });

test('migrationSql records each version ignoring only a duplicate version', () => {
  for (const dialect of ['postgres', 'sqlite'] as const) {
    const rows = SqlWorkflowStore.migrationSql(dialect)
      .split(';\n')
      .filter((s) => s.startsWith('insert'));

    expect(rows.length).toBeGreaterThan(0);

    for (const row of rows)
      expect(row.replace(/;$/, '')).toEndWith('on conflict (version) do nothing');
  }

  expect(SqlWorkflowStore.migrationSql('mysql')).toContain('insert ignore into');
});
