import type { Subprocess } from 'bun';
import type { ClusterWorker } from '../interfaces/cluster-options.interface';
import { SUPERVISOR_PID_ENV, WORKER_COUNT_ENV, WORKER_INDEX_ENV } from './cluster-worker';
import { workerBunOptions } from './self-command';

export interface SupervisorConfig {
  count: number;
  /** Command and arguments that start one worker. */
  command: string[];
  gracePeriod: number;
  maxRestarts: number;
  restartWindow: number;
  restartDelay: number;
  env?: (worker: ClusterWorker) => Record<string, string>;
  log?: (message: string) => void;
}

const SIGNALS = ['SIGTERM', 'SIGINT'] as const;

/**
 * Runs `count` workers until SIGTERM or SIGINT, then resolves with the exit code for this
 * process: 0 after a signal, 1 after a crash loop or a failed spawn. A worker that exits is
 * started again (same index) after `restartDelay`; more than `maxRestarts` restarts within
 * `restartWindow` stops them all. On a signal each worker gets the same signal, then SIGKILL
 * after `gracePeriod`; a second signal sends SIGKILL at once. A signal while a crash loop is
 * already stopping the workers counts as the first.
 */
export function supervise(config: SupervisorConfig): Promise<number> {
  const { count, command, log = (m) => console.error(`[bunavel] ${m}`) } = config;
  const workers: (Subprocess | undefined)[] = Array.from({ length: count });
  const timers = new Set<Timer>();
  const restarts: number[] = [];
  let stopping = false;
  let signalled = false;
  let exitCode = 0;
  let killTimer: Timer | undefined;
  let resolveDone!: (code: number) => void;
  const done = new Promise<number>((resolve) => (resolveDone = resolve));

  const later = (ms: number, fn: () => void) => {
    const t = setTimeout(() => {
      timers.delete(t);
      fn();
    }, ms);

    timers.add(t);
  };

  const killAll = () => {
    for (const w of workers)
      if (w && w.exitCode === null && w.signalCode === null) w.kill('SIGKILL');
  };

  const stop = (signal: NodeJS.Signals, code: number) => {
    if (stopping) return;

    stopping = true;
    exitCode = code;

    for (const t of timers) clearTimeout(t);

    timers.clear();

    for (const w of workers) w?.kill(signal);

    killTimer = setTimeout(() => {
      log(`workers still running ${config.gracePeriod}ms after ${signal}; sending SIGKILL`);
      killAll();
    }, config.gracePeriod);

    void Promise.all(workers.map((w) => w?.exited)).then(() => {
      clearTimeout(killTimer);

      for (const s of SIGNALS) process.off(s, onSignal);

      resolveDone(exitCode);
    });
  };

  const start = (index: number) => {
    if (stopping) return;

    const worker: ClusterWorker = { index, count };
    let child: Subprocess;

    try {
      child = Bun.spawn(command, {
        env: {
          ...process.env,
          ...config.env?.(worker),
          BUN_OPTIONS: workerBunOptions(),
          [WORKER_INDEX_ENV]: String(index),
          [WORKER_COUNT_ENV]: String(count),
          [SUPERVISOR_PID_ENV]: String(process.pid),
        },
        stdio: ['ignore', 'inherit', 'inherit'],
      });
    } catch (error) {
      log(`could not start worker ${index}: ${error instanceof Error ? error.message : error}`);
      stop('SIGTERM', 1);

      return;
    }

    workers[index] = child;
    void child.exited.then(() => {
      if (stopping || workers[index] !== child) return;

      const how = child.signalCode ? `signal ${child.signalCode}` : `code ${child.exitCode}`;
      const now = Date.now();

      restarts.push(now);

      while (restarts.length > 0 && now - restarts[0]! > config.restartWindow) restarts.shift();

      if (restarts.length > config.maxRestarts) {
        log(
          `worker ${index} exited (${how}); ${restarts.length} restarts within ${config.restartWindow}ms, stopping (crash loop)`,
        );
        stop('SIGTERM', 1);

        return;
      }

      log(`worker ${index} exited (${how}); restarting`);
      later(config.restartDelay, () => start(index));
    });
  };

  function onSignal(signal: NodeJS.Signals) {
    // A second signal: don't wait out the grace period.
    if (signalled) killAll();
    else stop(signal, 0);

    signalled = true;
  }

  for (const s of SIGNALS) process.on(s, onSignal);

  for (let i = 0; i < count; i++) start(i);

  return done;
}
