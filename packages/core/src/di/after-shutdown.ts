import { AFTER_SHUTDOWN_HOOK } from '../core.constants';
import type { Container } from './container';

/** How long the framework's last shutdown phase may take: a stalled log pipe can't hang close(). */
export const AFTER_SHUTDOWN_BUDGET_MS = 5000;

/**
 * @internal Runs the framework's last shutdown phase (AFTER_SHUTDOWN_HOOK, the logger closing
 * its output) after every app hook, giving up after AFTER_SHUTDOWN_BUDGET_MS.
 */
export async function runAfterShutdown(container: Container, signal?: string): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, AFTER_SHUTDOWN_BUDGET_MS);
    timer.unref?.();
  });

  try {
    await Promise.race([
      container
        .runHook(AFTER_SHUTDOWN_HOOK, signal, { reverse: true, isolate: true })
        .catch(() => {}),
      late,
    ]);
  } finally {
    clearTimeout(timer);
  }
}
