import { InjectionToken } from '@bunavel/core';

/**
 * Aborted when `app.close()` is called, before shutdown waits for an `init()` still running.
 * A bootstrap hook that waits on something outside the app (a broker, a connection) races
 * it, so a close during boot ends that wait instead of hanging: `inject(SHUTDOWN_SIGNAL)`.
 * The abort reason is the signal name passed to close() (e.g. `'SIGTERM'`), if any.
 */
export const SHUTDOWN_SIGNAL = new InjectionToken<AbortSignal>('SHUTDOWN_SIGNAL');
/** The controller behind SHUTDOWN_SIGNAL, which the Application aborts. Not exported. */
export const SHUTDOWN_CONTROLLER = new InjectionToken<AbortController>('SHUTDOWN_CONTROLLER');
