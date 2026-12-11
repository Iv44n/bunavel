import type { LocksLogger } from './interfaces/locks-logger.interface';
import { longTimeout } from './utils/long-timeout';

/**
 * Wait (up to `shutdownTimeout`) for decorated calls still running. The Locks service
 * calls it from beforeApplicationShutdown when any are running, then releases its locks.
 */
export async function waitForRunning(
  running: Set<Promise<unknown>>,
  shutdownTimeout: number,
  logger: LocksLogger,
): Promise<void> {
  let cancel: (() => void) | undefined;
  const timedOut = new Promise<'timeout'>((resolve) => {
    cancel = longTimeout(() => resolve('timeout'), shutdownTimeout, true);
  });
  const result = await Promise.race([
    Promise.allSettled(running).then(() => 'done' as const),
    timedOut,
  ]);

  cancel?.();

  if (result === 'timeout')
    logger.warn(
      `shutdown: ${running.size} lock-decorated call(s) still running after ${shutdownTimeout}ms; releasing their locks`,
    );
}
