import type { ClusterOptions, ClusterWorker } from '../interfaces/cluster-options.interface';
import { clusterWorker, isClusterWorker, isOrphanedWorker, supervisorPid } from './cluster-worker';
import { reloading, selfCommand } from './self-command';
import { supervise } from './supervisor';

/** How often a worker checks that its supervisor is still alive. */
const ORPHAN_CHECK_MS = 1_000;

/** `workers`, else `$WEB_CONCURRENCY`, else 1; `'auto'` is one per core. */
export function resolveWorkers(
  workers: ClusterOptions['workers'],
  env: Record<string, string | undefined> = process.env,
): number {
  const raw: number | string | undefined =
    workers ?? (env.WEB_CONCURRENCY === '' ? undefined : env.WEB_CONCURRENCY);

  if (raw === undefined) return 1;

  if (raw === 'auto') return Math.max(1, navigator.hardwareConcurrency);

  const n = Number(raw);

  if (!Number.isInteger(n) || n < 1) {
    const from = workers === undefined ? '$WEB_CONCURRENCY' : 'workers';

    throw new Error(`Bunavel.cluster(): ${from} must be an integer >= 1 or 'auto', got ${raw}`);
  }

  return n;
}

/**
 * Exits a worker (through its own SIGTERM shutdown) once its supervisor is gone, e.g. after a
 * SIGKILL to the supervisor alone: the worker is then re-parented and `process.ppid` changes.
 */
function watchSupervisor(): void {
  const supervisor = supervisorPid();

  if (supervisor === undefined) return;

  const timer = setInterval(() => {
    if (process.ppid === supervisor) return;

    clearInterval(timer);
    console.error('[bunavel] cluster supervisor is gone; stopping this worker');
    process.kill(process.pid, 'SIGTERM');
  }, ORPHAN_CHECK_MS);

  timer.unref();
}

export async function runCluster(
  bootstrap: (worker: ClusterWorker) => unknown,
  options: ClusterOptions = {},
): Promise<void> {
  if (isOrphanedWorker()) {
    console.error('[bunavel] cluster supervisor exited before this worker started; exiting');
    process.exit(1);
  }

  // A worker: run the app here.
  if (isClusterWorker()) {
    watchSupervisor();
    await bootstrap(clusterWorker());

    return;
  }

  let count = resolveWorkers(options.workers);

  if (count > 1 && reloading()) {
    console.error(
      `[bunavel] Bunavel.cluster(): running 1 process instead of ${count} under bun --watch / --hot.`,
    );
    count = 1;
  }

  if (count > 1 && process.platform !== 'linux') {
    if (process.platform === 'darwin') {
      console.error(
        `[bunavel] Bunavel.cluster(): macOS doesn't spread connections between processes sharing a port (SO_REUSEPORT balancing is Linux-only); ${count} workers start, but most connections reach one of them. Use this to try the cluster locally, not to scale.`,
      );
    } else {
      console.error(
        `[bunavel] Bunavel.cluster(): ${process.platform} can't share a port between processes; running 1 process instead of ${count}.`,
      );
      count = 1;
    }
  }

  if (count === 1) {
    const worker = clusterWorker();

    // Same variables as a worker would get, so the app reads its settings one way.
    if (options.env) Object.assign(process.env, options.env(worker));

    await bootstrap(worker);

    return;
  }

  console.error(`[bunavel] cluster: starting ${count} workers (supervisor pid ${process.pid})`);

  const code = await supervise({
    count,
    command: selfCommand(),
    gracePeriod: options.gracePeriod ?? 15_000,
    maxRestarts: options.maxRestarts ?? 3 * count,
    restartWindow: options.restartWindow ?? 10_000,
    restartDelay: options.restartDelay ?? 200,
    env: options.env,
  });

  // Handles opened by modules the supervisor imported (a pool, a timer) would keep it alive.
  process.exit(code);
}
