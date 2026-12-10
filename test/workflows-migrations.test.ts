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
 * Upgrading tables made by an earlier version: schema v1 (no `locked_by` index) to v2, both
 * with the script from `migrationSql({ from })` and with `migrate: true` at boot. Servers run
 * when TEST_PG_URL / TEST_MYSQL_URL are set.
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
    /** Tables at schema v1: today's script without migration 2. */
    const v1 = async () => {
      const prefix = `wfm${run}_${++seq}_`;
      dropped.push({ url: url!, prefix });
      const sql = new SQL({ url: url!, max: 4 });
      clients.push(sql);
      for (const s of statements(SqlWorkflowStore.migrationSql(dialect, { tablePrefix: prefix })))
        await sql.unsafe(s);
      const index = `${prefix}instances_lock_idx`;
      await sql.unsafe(
        dialect === 'mysql' ? `drop index ${index} on ${prefix}instances` : `drop index ${index}`,
      );
      await sql.unsafe(`delete from ${prefix}migrations where version > 1`);
      return { sql, prefix, index };
    };
    const state = async (sql: SQL, prefix: string, index: string) => {
      const [v] = await sql.unsafe(`select max(version) as v from ${prefix}migrations`);
      const lookup =
        dialect === 'postgres'
          ? `select 1 from pg_indexes where indexname = '${index}'`
          : dialect === 'mysql'
            ? `select 1 from information_schema.statistics where table_schema = database() and index_name = '${index}'`
            : `select 1 from sqlite_master where type = 'index' and name = '${index}'`;
      return { version: Number(v.v), indexed: (await sql.unsafe(lookup)).length > 0 };
    };

    test('migrationSql({ from: 1 }) upgrades v1 tables to v2, and again changes nothing', async () => {
      const { sql, prefix, index } = await v1();
      expect(await state(sql, prefix, index)).toEqual({ version: 1, indexed: false });
      const script = SqlWorkflowStore.migrationSql(dialect, { tablePrefix: prefix, from: 1 });
      for (const s of statements(script)) await sql.unsafe(s);
      expect(await state(sql, prefix, index)).toEqual({ version: 2, indexed: true });
      // Nothing left to apply from the current version.
      expect(SqlWorkflowStore.migrationSql(dialect, { tablePrefix: prefix, from: 2 })).toBe('');
    });

    test('migrate: false names the version to upgrade from; migrate: true upgrades', async () => {
      const { sql, prefix, index } = await v1();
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
      expect(await state(sql, prefix, index)).toEqual({ version: 2, indexed: true });
      const { id } = await client.start(Mig, undefined);
      await worker.drain();
      expect(await client.result(id)).toBe(1);
    });
  });
