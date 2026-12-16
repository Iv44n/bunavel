// Bunavel.cluster(): the helpers, then the supervisor against real worker processes
// (test/fixtures/cluster/main.ts) on a free port: start, restart, crash loop, signal forwarding,
// SIGKILL escalation and the orphan guard.
import { afterEach, describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { clusterShare, clusterWorker, isClusterWorker } from 'bunavel';
import { resolveWorkers } from '../packages/http/src/cluster/cluster';
import { parseWorkerMarkers, workerRole } from '../packages/http/src/cluster/cluster-worker';
import {
  reloading,
  selfCommand,
  workerBunOptions,
} from '../packages/http/src/cluster/self-command';
import { supervise } from '../packages/http/src/cluster/supervisor';
import { alive, cleanup, ClusterRun, freePort, until } from './fixtures/cluster/harness';

const MAIN = join(import.meta.dir, 'fixtures', 'cluster', 'main.ts');

afterEach(cleanup);

describe('cluster helpers', () => {
  test('clusterShare splits a budget so the shares add up and differ by at most one', () => {
    const shares = [0, 1, 2].map((index) => clusterShare(20, { index, count: 3 }));

    expect(shares).toEqual([7, 7, 6]);
    expect(clusterShare(2, { index: 3, count: 4 })).toBe(1);
    expect(clusterShare(20, { index: 0, count: 1 })).toBe(20);
    expect(() => clusterShare(0)).toThrow('total must be an integer >= 1');
  });

  test('worker markers: parsed and range-checked; outside a cluster index 0 of 1', () => {
    const env = (index: string, count: string) => ({
      BUNAVEL_WORKER_INDEX: index,
      BUNAVEL_WORKER_COUNT: count,
      BUNAVEL_SUPERVISOR_PID: '42',
    });

    expect(parseWorkerMarkers(env('2', '4'))).toEqual({
      worker: { index: 2, count: 4 },
      supervisorPid: 42,
    });
    expect(parseWorkerMarkers(env('4', '4'))).toBeUndefined();
    expect(parseWorkerMarkers(env('-1', '4'))).toBeUndefined();
    expect(parseWorkerMarkers(env('0', '0'))).toBeUndefined();
    expect(parseWorkerMarkers({ BUNAVEL_WORKER_INDEX: '0', BUNAVEL_WORKER_COUNT: '2' })).toBe(
      undefined,
    );
    expect(parseWorkerMarkers({})).toBeUndefined();
    expect(clusterWorker()).toEqual({ index: 0, count: 1 });
    expect(isClusterWorker()).toBe(false);
  });

  test('workerRole: a child of the supervisor is a worker; a grandchild is not; an orphan exits', () => {
    const found = { worker: { index: 0, count: 2 }, supervisorPid: 42 };
    const up = () => true;
    const down = () => false;

    expect(workerRole(undefined, 42, up)).toBe('none');
    expect(workerRole(found, 42, up)).toBe('worker');
    // Started by a worker: its parent is the worker, and the supervisor is alive.
    expect(workerRole(found, 777, up)).toBe('none');
    // Re-parented to PID 1 while the supervisor is alive (a detached grandchild).
    expect(workerRole(found, 1, up)).toBe('none');
    // The supervisor died before this worker loaded.
    expect(workerRole(found, 777, down)).toBe('orphan');
  });

  test('resolveWorkers: the option, else $WEB_CONCURRENCY, else 1', () => {
    expect(resolveWorkers(undefined, {})).toBe(1);
    expect(resolveWorkers(undefined, { WEB_CONCURRENCY: '' })).toBe(1);
    expect(resolveWorkers(undefined, { WEB_CONCURRENCY: '3' })).toBe(3);
    expect(resolveWorkers(2, { WEB_CONCURRENCY: '3' })).toBe(2);
    expect(resolveWorkers('auto', {})).toBe(navigator.hardwareConcurrency);
    expect(resolveWorkers(undefined, { WEB_CONCURRENCY: 'auto' })).toBe(
      navigator.hardwareConcurrency,
    );
    expect(() => resolveWorkers(undefined, { WEB_CONCURRENCY: 'x' })).toThrow('$WEB_CONCURRENCY');
    expect(() => resolveWorkers(0)).toThrow("workers must be an integer >= 1 or 'auto'");
  });

  test('selfCommand: bun + flags + entry + args, or the compiled executable + args', () => {
    expect(selfCommand(false, ['/bun', '/app/main.ts', '--x'], '/bun', ['--smol'])).toEqual([
      '/bun',
      '--smol',
      '/app/main.ts',
      '--x',
    ]);
    expect(selfCommand(true, ['/srv/app', '/$bunfs/root/app', '--x'], '/srv/app', [])).toEqual([
      '/srv/app',
      '--x',
    ]);
  });

  test('selfCommand drops debugger flags and the flags $BUN_OPTIONS already gives', () => {
    const execArgv = ['--smol', '--inspect', '--inspect-brk=9229', '--inspect-wait=x:1', '--hot'];

    expect(selfCommand(false, ['/bun', '/m.ts'], '/bun', execArgv, '--smol')).toEqual([
      '/bun',
      '--hot',
      '/m.ts',
    ]);
    expect(selfCommand(false, ['/bun', '/m.ts'], '/bun', ['--smol'], '--other')).toEqual([
      '/bun',
      '--smol',
      '/m.ts',
    ]);
    expect(workerBunOptions('--smol --inspect=9229')).toBe('--smol');
    expect(workerBunOptions(undefined)).toBeUndefined();
  });

  test('reloading: --watch or --hot as flags or in $BUN_OPTIONS', () => {
    expect(reloading(['--watch'], undefined)).toBe(true);
    expect(reloading([], '--hot')).toBe(true);
    expect(reloading(['--smol'], '--no-clear-screen')).toBe(false);
  });

  test('a worker that cannot be spawned stops the supervisor with exit code 1', async () => {
    const logs: string[] = [];
    const code = await supervise({
      count: 2,
      command: ['/nonexistent/bunavel-cluster-test'],
      gracePeriod: 1_000,
      maxRestarts: 5,
      restartWindow: 10_000,
      restartDelay: 10,
      log: (m) => logs.push(m),
    });

    expect(code).toBe(1);
    expect(logs.join('\n')).toContain('could not start worker 0');
  });
});

function run(env: Record<string, string>, flags: string[] = []) {
  return new ClusterRun([process.execPath, ...flags, MAIN], { WORKERS: '2', ...env });
}

describe('Bunavel.cluster() supervisor', () => {
  test('starts N workers with index, count and per-worker env; SIGTERM stops them all', async () => {
    const port = freePort();
    const c = run({ PORT: String(port), WORKERS: '3' });
    const ready = await c.allReady(3);

    expect(ready.map((r) => [r.index, r.count, r.pool])).toEqual([
      [0, 3, '4'],
      [1, 3, '3'],
      [2, 3, '3'],
    ]);
    expect(new Set(ready.map((r) => r.pid)).size).toBe(3);

    // Every worker listens on the one port (reusePort on by default in a worker).
    const res = await fetch(`http://127.0.0.1:${port}/pid`);
    const body = (await res.json()) as { pid: number; marker: string | null };

    expect(ready.map((r) => r.pid)).toContain(body.pid);
    // Removed from the worker's env, so its own child processes aren't taken for workers.
    expect(body.marker).toBeNull();

    c.proc.kill('SIGTERM');
    expect(await c.proc.exited).toBe(0);
    await until(() => ready.every((r) => !alive(r.pid)), 5_000, 'workers to exit');
  });

  test('restarts a worker that dies, with the same index', async () => {
    const c = run({ PORT: String(freePort()) });
    const [first] = await c.allReady(2);

    process.kill(first!.pid, 'SIGKILL');
    await until(
      () => c.ready.some((r) => r.index === 0 && r.pid !== first!.pid),
      10_000,
      'worker 0 to restart',
    );
    expect(c.output).toContain('worker 0 exited (signal SIGKILL); restarting');

    c.proc.kill('SIGTERM');
    expect(await c.proc.exited).toBe(0);
  });

  test('a signal during the restart delay stops without starting the worker again', async () => {
    const c = run({ PORT: String(freePort()), RESTART_DELAY: '2000' });
    const [first] = await c.allReady(2);

    process.kill(first!.pid, 'SIGKILL');
    await until(() => c.output.includes('worker 0 exited'), 5_000, 'the exit to be logged');
    c.proc.kill('SIGTERM');
    expect(await c.proc.exited).toBe(0);
    expect(c.ready.filter((r) => r.index === 0)).toHaveLength(1);
  });

  test('--inspect is not passed to workers, so they do not fight for its port', async () => {
    const c = run({ PORT: String(freePort()) }, [`--inspect=127.0.0.1:${freePort()}`]);

    await c.allReady(2);
    await Bun.sleep(300);
    expect(c.output).not.toContain('restarting');
    c.proc.kill('SIGTERM');
    expect(await c.proc.exited).toBe(0);
  });

  test('under bun --watch the app runs in one process', async () => {
    const c = run({ PORT: String(freePort()) }, ['--watch', '--no-clear-screen']);
    const [only] = await c.allReady(1);

    expect(only).toMatchObject({ index: 0, count: 1, pid: c.proc.pid });
    expect(c.output).toContain('running 1 process instead of 2 under bun --watch');
    c.proc.kill('SIGTERM');
    await c.proc.exited;
  });

  test('a crash loop stops the supervisor with exit code 1', async () => {
    const c = run({ PORT: String(freePort()), CRASH: '1', MAX_RESTARTS: '4' });

    expect(await c.proc.exited).toBe(1);
    expect(c.output).toContain('exited (code 3)');
    expect(c.output).toContain('crash loop');
  });

  test('workers that ignore SIGTERM get SIGKILL after the grace period', async () => {
    const c = run({ PORT: String(freePort()), IGNORE_TERM: '1', GRACE: '300' });
    const ready = await c.allReady(2);
    const started = Date.now();

    c.proc.kill('SIGTERM');
    expect(await c.proc.exited).toBe(0);
    expect(Date.now() - started).toBeGreaterThanOrEqual(250);
    expect(c.output).toContain('sending SIGKILL');
    await until(() => ready.every((r) => !alive(r.pid)), 5_000, 'workers to be killed');
  });

  test('a second signal kills at once instead of waiting out the grace period', async () => {
    const c = run({ PORT: String(freePort()), IGNORE_TERM: '1', GRACE: '60000' });
    const ready = await c.allReady(2);

    c.proc.kill('SIGTERM');
    await Bun.sleep(100);
    c.proc.kill('SIGINT');
    expect(await c.proc.exited).toBe(0);
    await until(() => ready.every((r) => !alive(r.pid)), 5_000, 'workers to be killed');
  });

  test('workers stop by themselves when the supervisor is SIGKILLed', async () => {
    const c = run({ PORT: String(freePort()) });
    const ready = await c.allReady(2);

    c.proc.kill('SIGKILL');
    await c.proc.exited;
    await until(() => ready.every((r) => !alive(r.pid)), 8_000, 'orphaned workers to exit');
  });

  test('WORKERS=1 runs the app in this process, without a supervisor', async () => {
    const c = run({ PORT: String(freePort()), WORKERS: '1' });
    const [only] = await c.allReady(1);

    expect(only).toMatchObject({ index: 0, count: 1, pid: c.proc.pid, pool: '10' });

    c.proc.kill('SIGTERM');
    await c.proc.exited;
  });
});
