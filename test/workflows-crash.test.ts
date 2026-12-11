import { afterAll, describe, expect, test } from 'bun:test';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SQL } from 'bun';

/*
 * Kill -9 a worker mid-step, start another process, and check the instance resumes from its
 * journal: the step before the crash doesn't run again, the one cut short does (at least once).
 * SQLite (a file shared by the two processes) always; Postgres and MySQL when their URL is set.
 */
const base = join(tmpdir(), `bunavel-wf-crash-${process.pid}-${Date.now()}`);
const TARGETS = [
  ['SQLite', `sqlite://${base}.sqlite`],
  ['Postgres', process.env.TEST_PG_URL],
  ['MySQL', process.env.TEST_MYSQL_URL],
  ['MariaDB', process.env.TEST_MARIADB_URL],
] as const;

afterAll(() => {
  for (const suffix of ['.sqlite', '.sqlite-wal', '.sqlite-shm'])
    rmSync(base + suffix, { force: true });
});

async function waitFor(check: () => boolean, ms: number): Promise<void> {
  const until = Date.now() + ms;

  while (!check()) {
    if (Date.now() > until) throw new Error('timed out');

    await Bun.sleep(20);
  }
}

for (const [label, url] of TARGETS)
  describe.skipIf(!url)(`workflow crash recovery on ${label}`, () => {
    test('a worker killed mid-step: another process resumes from the journal', async () => {
      const prefix = `wfcrash_${label.toLowerCase()}_${process.pid}_`;
      const logFile = `${base}-${label}.log`;
      const env = { ...process.env, WF_DB: url!, WF_LOG: logFile, WF_PREFIX: prefix };
      const lines = () =>
        existsSync(logFile) ? readFileSync(logFile, 'utf8').trim().split('\n') : [];

      try {
        const first = Bun.spawn(['bun', `${import.meta.dir}/fixtures/workflows-crash-worker.ts`], {
          env: { ...env, WF_HANG: '1', WF_START: '1' },
          stdout: 'ignore',
          stderr: 'inherit',
        });

        await waitFor(() => lines().includes('two-start'), 20_000);
        first.kill(9);
        await first.exited;

        const second = Bun.spawn(['bun', `${import.meta.dir}/fixtures/workflows-crash-worker.ts`], {
          env: { ...env, WF_HANG: '0' },
          stdout: 'pipe',
          stderr: 'inherit',
        });
        const out = await new Response(second.stdout).text();

        expect(await second.exited).toBe(0);
        expect(out).toContain('DONE finished');
        expect(lines()).toEqual(['one', 'two-start', 'two-start', 'three']);
      } finally {
        rmSync(logFile, { force: true });
        const admin = new SQL(url!);

        for (const t of [
          'instances',
          'journal',
          'signals',
          'waits',
          'schedules',
          'rate_limits',
          'locks',
          'migrations',
        ])
          await admin.unsafe(`drop table if exists ${prefix}${t}`);

        await admin.close();
      }
    }, 60_000);
  });
