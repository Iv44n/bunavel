// Bunavel.cluster() from a build: workers are started with the same command as the supervisor,
// which is `bun dist/main.js` for a bundle and the executable alone for `bun build --compile`.
import { afterAll, afterEach, describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { tempDir } from './fixtures/cli-harness';
import { alive, cleanup, ClusterRun, freePort, until } from './fixtures/cluster/harness';

const MAIN = join(import.meta.dir, 'fixtures', 'cluster', 'main.ts');
const { dir: out, cleanup: removeOut } = tempDir('bunavel-cluster-build-');

afterEach(cleanup);
afterAll(removeOut);

async function build(args: string[]) {
  const proc = Bun.spawn([process.execPath, 'build', MAIN, '--target', 'bun', ...args], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const [code, stderr] = await Promise.all([proc.exited, new Response(proc.stderr).text()]);

  expect(stderr).not.toContain('error');
  expect(code).toBe(0);
}

async function servesAndStops(cmd: string[]) {
  const port = freePort();
  const c = new ClusterRun(cmd, { PORT: String(port), WORKERS: '2' });
  const ready = await c.allReady(2);

  expect(ready.map((r) => [r.index, r.count])).toEqual([
    [0, 2],
    [1, 2],
  ]);

  const res = await fetch(`http://127.0.0.1:${port}/pid`);

  expect(ready.map((r) => r.pid)).toContain(((await res.json()) as { pid: number }).pid);

  c.proc.kill('SIGTERM');
  expect(await c.proc.exited).toBe(0);
  await until(() => ready.every((r) => !alive(r.pid)), 5_000, 'workers to exit');
}

describe('Bunavel.cluster() from a build', () => {
  test('bun dist/main.js', async () => {
    const dir = join(out, 'bundle');

    await build(['--outdir', dir]);
    await servesAndStops([process.execPath, join(dir, 'main.js')]);
  }, 60_000);

  test('a bun build --compile executable', async () => {
    const exe = join(out, 'compiled', 'app');

    await build(['--compile', '--outfile', exe]);
    await servesAndStops([exe]);
  }, 120_000);
});
