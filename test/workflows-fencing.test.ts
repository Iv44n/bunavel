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
} from 'bunavel/workflows';
import { bootWorkflows, closeWorkflowApps } from './fixtures/workflows-helpers';

/*
 * Journal writes, signal consumes and saves are fenced by the execution's lease in one statement
 * (Postgres, MySQL) or one IMMEDIATE transaction (SQLite). These tests steal the lease WHILE the
 * write is under way: the steal holds the instance row (or SQLite's write lock) uncommitted, the
 * write starts and must wait, the steal commits, and the write must then see the new token and
 * write nothing. Servers run when TEST_PG_URL / TEST_MYSQL_URL are set.
 */
const dir = join(tmpdir(), `bunavel-wf-fence-${process.pid}-${Date.now()}`);
const BACKENDS = [
  ['SQLite', `sqlite://${dir}.sqlite`],
  ['Postgres', process.env.TEST_PG_URL],
  ['MySQL', process.env.TEST_MYSQL_URL],
  ['MariaDB', process.env.TEST_MARIADB_URL],
  // The store's single statements run at the connection's level: here the stricter one, where a
  // lease changed under a statement fails it (40001) and the retry must fence it.
  ['Postgres (repeatable read)', process.env.TEST_PG_URL],
] as const;
const run = Bun.randomUUIDv7().replaceAll('-', '').slice(-8);
let seq = 0;
const clients: SQL[] = [];
const dropped: Array<{ url: string; prefix: string }> = [];
/** Steals still open when a test ends (it failed): committed so the tables can be dropped. */
const open: Array<() => Promise<void>> = [];
const TABLES = ['instances', 'journal', 'signals', 'waits', 'schedules', 'rate_limits', 'locks'];

afterEach(async () => {
  for (const commit of open.splice(0)) await commit().catch(() => {});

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

@Workflow('fenced')
class Fenced implements WorkflowRunner<void, void> {
  async run(ctx: WorkflowContext) {
    await ctx.step('s', () => 1);
  }
}

const entry = (name: string, result: string) => ({
  seq: 0,
  kind: 'step' as const,
  name,
  state: 'done' as const,
  result,
  error: undefined,
  attempts: 1,
  wakeAt: undefined,
  progress: undefined,
  startedAt: 1,
  finishedAt: 1,
});

/**
 * Hold a steal of `id`'s lease open: `locked` once the steal has the row (SQLite: the write
 * lock, from another process, since a busy wait blocks this thread), `commit()` to commit it.
 */
function steal(url: string, table: string, id: string) {
  const token = `stolen-${Bun.randomUUIDv7()}`;

  if (url.startsWith('sqlite')) {
    const child = Bun.spawn(
      [
        process.execPath,
        '-e',
        `const { Database } = require('bun:sqlite');
         const db = new Database(process.argv[1]);
         db.run('begin immediate');
         db.run('update ${table} set locked_by = ? where id = ?', [process.argv[2], process.argv[3]]);
         console.log('locked');
         setTimeout(() => { db.run('commit'); process.exit(0); }, 300);`,
        url.slice('sqlite://'.length),
        token,
        id,
      ],
      { stdout: 'pipe' },
    );
    const locked = (async () => {
      const reader = child.stdout.getReader();
      const { value } = await reader.read();

      expect(new TextDecoder().decode(value)).toContain('locked');
    })();
    const commit = async () => void (await child.exited);

    open.push(commit);

    return { token, locked, commit };
  }

  const sql = new SQL({ url, max: 1 });

  clients.push(sql);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  let locked!: () => void;
  const held = new Promise<void>((resolve) => (locked = resolve));
  const done = sql.begin(async (tx) => {
    await tx`update ${tx(table)} set locked_by = ${token} where id = ${id}`;
    locked();
    await gate;
  });

  const commit = async () => {
    release();
    await done;
  };

  open.push(commit);

  return { token, locked: held, commit };
}

/** Whether `p` is still pending after `ms`. */
async function pendingAfter(p: Promise<unknown>, ms: number): Promise<boolean> {
  const marker = Symbol('pending');

  return (await Promise.race([p, Bun.sleep(ms).then(() => marker)])) === marker;
}

for (const [label, url] of BACKENDS)
  describe.skipIf(!url)(`workflow lease fencing on ${label}`, () => {
    const boot = async () => {
      const prefix = `wff${run}_${++seq}_`;

      dropped.push({ url: url!, prefix });
      const sql = new SQL({
        url: url!,
        max: 8,
        ...(label.includes('repeatable')
          ? { connection: { default_transaction_isolation: 'repeatable read' } }
          : {}),
      });

      clients.push(sql);
      const t = await bootWorkflows([Fenced], { store: { sql, tablePrefix: prefix } });
      const store = t.app.get(SqlWorkflowStore);

      const lease = async () => {
        const { id } = await t.client.start(Fenced, undefined);
        const [record] = await store.claim({
          now: t.clock.now(),
          leaseMs: 30_000,
          max: 1,
          workflows: [{ name: 'fenced', versions: [1] }],
          exclude: [],
        });

        expect(record!.id).toBe(id);

        return record!;
      };

      return { ...t, store, lease, table: `${prefix}instances` };
    };

    test('a journal write racing a steal waits for it, then writes nothing', async () => {
      const { store, lease, table } = await boot();
      const r = await lease();
      const thief = steal(url!, table, r.id);

      await thief.locked;
      const write = store.journal.write(r.id, r.lockedBy!, [entry('s', 'stale')]);

      if (!url!.startsWith('sqlite')) expect(await pendingAfter(write, 150)).toBe(true);

      await thief.commit();
      expect(await write).toBeUndefined();
      expect(await store.journal.load(r.id)).toEqual([]);
      // The thief's lease writes, and gets back what it wrote.
      const own = await store.journal.write(r.id, thief.token, [entry('s', 'thief')]);

      expect(own![0]!.result).toBe('thief');
    });

    test('a signal consume racing a steal waits for it, then takes nothing', async () => {
      const { store, lease, table, client } = await boot();
      const r = await lease();

      await client.signal(r.id, 'go', 1);
      const [sig] = await store.journal.pending(r.id, 'go', null);
      const thief = steal(url!, table, r.id);

      await thief.locked;
      const consume = store.journal.consume(r.id, r.lockedBy!, sig!, entry('signal:go', '1'), 5);

      if (!url!.startsWith('sqlite')) expect(await pendingAfter(consume, 150)).toBe(true);

      await thief.commit();
      expect(await consume).toBe('fenced');
      expect(await store.journal.pending(r.id, 'go', null)).toHaveLength(1);
      expect(await store.journal.load(r.id)).toEqual([]);
    });

    test('a save racing a steal waits for it, then saves nothing', async () => {
      const { store, lease, table, client } = await boot();
      const r = await lease();
      const thief = steal(url!, table, r.id);

      await thief.locked;
      const outcome = {
        status: 'completed' as const,
        availableAt: null,
        wakesSeen: r.wakes,
        journal: [],
        keyedWaits: [],
        finishedAt: 9,
        waitsRows: false,
      };
      const save = store.save(r.lockedBy!, r, outcome, 9);

      if (!url!.startsWith('sqlite')) expect(await pendingAfter(save, 150)).toBe(true);

      await thief.commit();
      expect(await save).toBe(false);
      expect((await client.getStatus(r.id)).status).toBe('running');
    });

    test('writes batched together are fenced row by row', async () => {
      const { store, lease, table } = await boot();
      const a = await lease();
      const b = await lease();
      const thief = steal(url!, table, a.id);

      await thief.locked;
      await thief.commit();
      // Issued in the same tick: they share one statement.
      const [stale, held] = await Promise.all([
        store.journal.write(a.id, a.lockedBy!, [entry('s', 'stale')]),
        store.journal.write(b.id, b.lockedBy!, [entry('s', 'b'), entry('t', 'b2')]),
      ]);

      expect(stale).toBeUndefined();
      expect(held!.map((e) => e.result)).toEqual(['b', 'b2']);
      expect(await store.journal.load(a.id)).toEqual([]);
      expect((await store.journal.load(b.id)).map((e) => e.result)).toEqual(['b', 'b2']);
      // A finished entry is never overwritten: a second writer gets the first's value back.
      const [again] = await Promise.all([
        store.journal.write(b.id, b.lockedBy!, [entry('s', 'late')]),
        store.journal.write(b.id, b.lockedBy!, [entry('u', 'new')]),
      ]);

      expect(again![0]!.result).toBe('b');
    });
  });
