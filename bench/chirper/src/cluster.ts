import type { Subprocess } from 'bun';
import { maxConnections } from './config';

/**
 * Optional multi-process serving. `WEB_CONCURRENCY=N` (default 1) starts N server processes that
 * share the port with `reusePort` (Linux SO_REUSEPORT spreads connections between them) and
 * split DB_MAX_CONNECTIONS, so together they open no more connections than one process would.
 */
const CHILD = 'CHIRPER_WEB_CHILD';
/** A child that ignores SIGTERM this long is killed. */
const KILL_AFTER_MS = 2_000;
/** A restarted child waits this long, so a failing one doesn't spin. */
const RESTART_DELAY_MS = 200;
/** More than `3 * N` exits within this window is a crash loop: the supervisor stops. */
const CRASH_WINDOW_MS = 10_000;

export function webConcurrency(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.WEB_CONCURRENCY;

  if (raw === undefined || raw === '') return 1;

  const n = Number(raw);

  if (!Number.isInteger(n) || n < 1) throw new Error('WEB_CONCURRENCY must be an integer >= 1');

  return n;
}

/** Whether this process is one of several sharing the port. */
export function isClusterChild(env: NodeJS.ProcessEnv = process.env): boolean {
  return env[CHILD] === '1';
}

/** `total` connections split between `n` processes: shares differ by at most one, each >= 1. */
export function connectionQuotas(total: number, n: number): number[] {
  return Array.from({ length: n }, (_, i) =>
    Math.max(1, Math.floor(total / n) + (i < total % n ? 1 : 0)),
  );
}

/**
 * Runs the server processes until SIGTERM or SIGINT. Resolves false when this process should
 * serve itself instead (one process, or already a child). A child that exits is logged and
 * restarted; a crash loop stops them all. On a signal every child gets SIGTERM, then SIGKILL
 * if it is still running after a grace period.
 */
export async function superviseCluster(argv: string[]): Promise<boolean> {
  const n = webConcurrency();

  if (n === 1 || isClusterChild()) return false;

  if (process.platform !== 'linux')
    throw new Error('WEB_CONCURRENCY greater than 1 needs Linux (SO_REUSEPORT)');

  const quotas = connectionQuotas(maxConnections(), n);
  const children: (Subprocess | undefined)[] = [];
  let stopping = false;
  let exits = 0;
  let windowStart = Date.now();
  let resolveStopped!: () => void;
  const stopped = new Promise<void>((resolve) => (resolveStopped = resolve));

  const start = (index: number) => {
    if (stopping) return;

    const child = Bun.spawn([process.execPath, ...argv], {
      env: {
        ...process.env,
        [CHILD]: '1',
        WEB_CONCURRENCY: '1',
        DB_MAX_CONNECTIONS: `${quotas[index]}`,
      },
      stdio: ['ignore', 'inherit', 'inherit'],
    });

    children[index] = child;
    void child.exited.then((code) => {
      if (stopping || children[index] !== child) return;

      const now = Date.now();

      if (now - windowStart > CRASH_WINDOW_MS) {
        exits = 0;
        windowStart = now;
      }

      if (++exits > n * 3) {
        console.error(`web process ${index} exited (${code}); crash loop, shutting down`);
        process.exitCode = 1;
        shutdown();

        return;
      }

      console.error(`web process ${index} exited (${code}); restarting`);
      setTimeout(() => start(index), RESTART_DELAY_MS);
    });
  };

  const shutdown = () => {
    if (stopping) return;

    stopping = true;

    for (const child of children) child?.kill('SIGTERM');

    const kill = setTimeout(() => {
      for (const child of children) if (child?.exitCode === null) child.kill('SIGKILL');
    }, KILL_AFTER_MS);

    void Promise.all(children.map((c) => c?.exited)).then(() => {
      clearTimeout(kill);
      resolveStopped();
    });
  };

  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);

  for (let i = 0; i < n; i++) start(i);

  console.error(`supervising ${n} web processes, ${quotas.join('+')} database connections`);

  // Pending child.exited promises keep the process alive until shutdown resolves this.
  await stopped;

  return true;
}
