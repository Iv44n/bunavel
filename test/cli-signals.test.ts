// `bunavel start` and Ctrl-C: the app's graceful shutdown must complete, whether the signal
// comes from a terminal (the whole process group) or from a supervisor without one.
import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { BIN, REPO } from './fixtures/cli-harness';

const fixture = join(REPO, 'test', 'fixtures', 'cli-shutdown');
const python = Bun.which('python3');

describe.skipIf(!python)('Ctrl-C during a slow onApplicationShutdown', () => {
  for (const mode of ['tty', 'no-tty']) {
    test(`${mode}: the shutdown finishes and the CLI exits 0`, async () => {
      const proc = Bun.spawn(
        [python!, join(fixture, 'ctrl-c.py'), process.execPath, BIN, fixture, mode],
        { stdout: 'pipe', stderr: 'pipe' },
      );
      const out = await new Response(proc.stdout).text();

      await proc.exited;
      expect(out).toContain('SHUTDOWN DONE SIGINT');
      expect(out).toContain('EXIT 0');
    }, 30_000);
  }
});
