import type { ClusterWorker } from '../interfaces/cluster-options.interface';

/** Set by the supervisor on each worker it starts. */
export const WORKER_INDEX_ENV = 'BUNAVEL_WORKER_INDEX';
export const WORKER_COUNT_ENV = 'BUNAVEL_WORKER_COUNT';
/** Lets a worker exit if the supervisor dies without stopping it. */
export const SUPERVISOR_PID_ENV = 'BUNAVEL_SUPERVISOR_PID';

const SINGLE: ClusterWorker = Object.freeze({ index: 0, count: 1 });

export interface WorkerMarkers {
  worker: ClusterWorker;
  supervisorPid: number;
}

/** The supervisor's markers in `env`, or undefined when they're missing or malformed. */
export function parseWorkerMarkers(
  env: Record<string, string | undefined>,
): WorkerMarkers | undefined {
  const index = Number(env[WORKER_INDEX_ENV]);
  const count = Number(env[WORKER_COUNT_ENV]);
  const supervisor = Number(env[SUPERVISOR_PID_ENV]);

  if (env[WORKER_INDEX_ENV] === undefined) return undefined;

  if (!Number.isInteger(count) || count < 1) return undefined;

  if (!Number.isInteger(index) || index < 0 || index >= count) return undefined;

  if (!Number.isInteger(supervisor) || supervisor <= 0) return undefined;

  return { worker: Object.freeze({ index, count }), supervisorPid: supervisor };
}

export type WorkerRole = 'worker' | 'orphan' | 'none';

/**
 * What the markers make this process. Only a direct child of the supervisor is a worker: a
 * process a worker starts inherits the variables (Bun.spawn passes the original environment),
 * but its parent is the worker. With the markers set, a parent that isn't the supervisor while
 * the supervisor is gone means the supervisor died before this worker
 * loaded: an orphan, which must exit rather than start a cluster of its own.
 */
export function workerRole(
  found: WorkerMarkers | undefined,
  ppid: number,
  isAlive: (pid: number) => boolean,
): WorkerRole {
  if (!found) return 'none';

  if (ppid === found.supervisorPid) return 'worker';

  return isAlive(found.supervisorPid) ? 'none' : 'orphan';
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);

    return true;
  } catch (error) {
    // EPERM: the process exists but belongs to another user.
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

const found = parseWorkerMarkers(process.env);
const role = workerRole(found, process.ppid, pidAlive);
const markers = role === 'worker' ? found : undefined;

// Hidden from app code, which reads clusterWorker() instead. Child processes may still inherit
// them; workerRole() is what keeps those from counting as workers.
delete process.env[WORKER_INDEX_ENV];
delete process.env[WORKER_COUNT_ENV];
delete process.env[SUPERVISOR_PID_ENV];

/** Whether this process was started as a worker by a supervisor that has since died. */
export function isOrphanedWorker(): boolean {
  return role === 'orphan';
}

/** This worker's supervisor PID; undefined outside a cluster. */
export function supervisorPid(): number | undefined {
  return markers?.supervisorPid;
}

/** Whether this process is a worker started by `Bunavel.cluster()`. */
export function isClusterWorker(): boolean {
  return markers !== undefined;
}

/**
 * This process's index and the worker count, from anywhere (a config factory, a provider):
 *
 *   const { index, count } = clusterWorker();
 *
 * Outside a cluster, or with one worker: `{ index: 0, count: 1 }`.
 */
export function clusterWorker(): ClusterWorker {
  return markers?.worker ?? SINGLE;
}

/**
 * This worker's share of a budget meant for the whole app, so N workers together stay within it:
 *
 *   new SQL({ url, max: clusterShare(20) }); // 4 workers: 5 connections each
 *
 * Shares differ by at most one (20 over 3 workers: 7, 7, 6) and are at least 1 each, so with
 * fewer than `count` to share they add up to more than `total`. Outside a cluster it returns
 * `total`.
 */
export function clusterShare(total: number, worker: ClusterWorker = clusterWorker()): number {
  if (!Number.isInteger(total) || total < 1)
    throw new Error(`clusterShare: total must be an integer >= 1, got ${total}`);

  const { index, count } = worker;

  return Math.max(1, Math.floor(total / count) + (index < total % count ? 1 : 0));
}
