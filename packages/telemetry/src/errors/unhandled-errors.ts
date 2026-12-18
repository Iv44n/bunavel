import { currentObservedCall, type Instrumentation } from '@bunavel/core/internal';
import { printLikeBun, rejectionMode, warnLikeBun, watching } from './bun-process';
import { EXIT_FLUSH_MS } from './errors.constants';

/** The process event an error escaped through. */
export type UnhandledOrigin = 'uncaughtException' | 'unhandledRejection';

/**
 * One app's recorder. `ownsExit`: bunavel ends the process on this error itself; the
 * recorder then returns its flush, which bunavel waits for (up to EXIT_FLUSH_MS).
 */
export interface UnhandledRecorder {
  exceptions: boolean;
  rejections: boolean;
  record(error: unknown, origin: UnhandledOrigin, ownsExit: boolean): Promise<void> | undefined;
}

type Entry = { instrumentation: Instrumentation; recorder: UnhandledRecorder };
type Listener = (...args: never[]) => void;

/**
 * Process-wide, on globalThis: one set of listeners however many apps record unhandled
 * errors, and however many times this module is evaluated (`bun --hot` evaluates it again
 * on every change). The listeners are made once, with the first copy, and read the state
 * from here.
 */
interface State {
  recorders: Entry[];
  monitoring: boolean;
  listening: boolean;
  /** bunavel's uncaughtException listener is on (the app has none of its own). */
  exceptionListening: boolean;
  tracking: boolean;
  /** The monitor just delivered a rejection: the listener sees it in the same turn. */
  monitorTurn: boolean;
  /** bunavel is ending the process (waiting for the flush). */
  exiting: boolean;
  onMonitor: (error: unknown, origin: string) => void;
  onRejection: (reason: unknown) => void;
  onException: (error: unknown, origin: string) => void;
  onNewListener: (event: string | symbol, listener: Listener) => void;
  onRemoveListener: (event: string | symbol, listener: Listener) => void;
}

/**
 * The state's key carries its shape's version: bump it whenever State changes, so a copy
 * of bunavel with another shape (two versions in one process) keeps a state of its own
 * instead of reading one it doesn't understand. The listener marker isn't versioned:
 * every copy counts every copy's listeners as bunavel's, not the app's.
 */
const STATE = Symbol.for('bunavel.telemetry.unhandled-errors.v2');
const OURS = Symbol.for('bunavel.telemetry.unhandled-errors.listener');

const mark = <F extends Listener>(f: F): F => Object.assign(f, { [OURS]: true });

/** Whether a listener is bunavel's (a `once` wrapper names its listener). */
function isOurs(listener: unknown): boolean {
  const l = listener as { [OURS]?: boolean; listener?: { [OURS]?: boolean } } | undefined;

  return l?.[OURS] === true || l?.listener?.[OURS] === true;
}

/** The app's own listeners for a process event. */
const appListeners = (event: 'unhandledRejection' | 'uncaughtException'): number =>
  process.listeners(event).filter((l) => !isOurs(l)).length;
const others = (): number => appListeners('unhandledRejection');

const state: State = ((globalThis as { [STATE]?: State })[STATE] ??= createState());

function deliver(
  error: unknown,
  origin: UnhandledOrigin,
  ownsExit: boolean,
  passive = false,
): Promise<void> | undefined {
  // A rejection the monitor saw is crashing the process as an exception would: it goes to
  // an app recording either.
  const wants = (r: UnhandledRecorder): boolean =>
    origin === 'uncaughtException' ? r.exceptions : r.rejections || (passive && r.exceptions);
  const current = currentObservedCall()?.instrumentation;
  const target =
    state.recorders.find((r) => r.instrumentation === current && wants(r.recorder)) ??
    state.recorders.findLast((r) => wants(r.recorder));

  try {
    return target?.recorder.record(error, origin, ownsExit);
  } catch {
    // Recording must never turn one crash into another.
    return undefined;
  }
}

/** Exits 1 once the flush settles, or EXIT_FLUSH_MS (and a little) passes. */
function exitAfter(flush: Promise<void> | undefined): void {
  state.exiting = true;

  const exit = (): never => process.exit(1);

  if (!flush) exit();

  // A little past the flush's own deadline, so its export-failed warning is printed.
  setTimeout(exit, EXIT_FLUSH_MS + 50);
  void flush!.then(exit, exit);
}

function createState(): State {
  const s = {
    recorders: [],
    monitoring: false,
    listening: false,
    exceptionListening: false,
    tracking: false,
    monitorTurn: false,
    exiting: false,
  } as unknown as State;

  /**
   * `uncaughtExceptionMonitor` sees every uncaught exception, and every rejection Bun
   * raises as one (`--unhandled-rejections=strict`, or an explicit `throw` with no
   * rejection listener), before the process acts on it, and changes nothing.
   */
  s.onMonitor = mark((error: unknown, origin: string) => {
    const rejection = origin === 'unhandledRejection';

    if (rejection) {
      s.monitorTurn = true;
      queueMicrotask(() => (s.monitorTurn = false));
    }

    // With bunavel's own uncaughtException listener on, that listener records it.
    if (s.exceptionListening) return;

    void deliver(error, rejection ? 'unhandledRejection' : 'uncaughtException', false, rejection);
  });

  /**
   * The app has no uncaughtException listener of its own: bunavel's takes the exit Bun would
   * have made, to let the crash span's export finish first. It records the error, prints it
   * as Bun does, and exits 1 once the export settles (EXIT_FLUSH_MS at most). Under
   * `--watch` / `--hot` it only prints, and the process stays up, as Bun keeps it. A rejection
   * Bun raises as an uncaught exception (`strict`, or an explicit `throw` with no rejection
   * listener) comes here too, as `unhandledRejection`.
   */
  s.onException = mark((error: unknown, origin: string) => {
    if (s.exiting) return;

    const rejection = origin === 'unhandledRejection';
    const ownsExit = !watching();
    const flush = deliver(
      error,
      rejection ? 'unhandledRejection' : 'uncaughtException',
      ownsExit,
      rejection,
    );

    try {
      printLikeBun(error);
    } catch {
      // stderr closed: the exit still happens.
    }

    if (ownsExit) exitAfter(flush);
  });

  /**
   * Listening for `unhandledRejection` would by itself stop Bun acting on one. Alone (no
   * listener of the app's), in the default mode, this does what Bun does without it:
   * prints the error and exits 1 (only prints under `--watch` / `--hot`), or under
   * `warn-with-error-code` warns and sets the exit code. With a listener of the app's,
   * that listener decides. Under an explicit `throw` it's only added while the app has a
   * listener (Bun raises the rejection otherwise, and the monitor sees it).
   *
   * Prepended, so it runs first and counts the app's listeners before a `once` one
   * removes itself.
   */
  s.onRejection = mark((reason: unknown) => {
    if (s.exiting) return;

    const alone = others() === 0;
    const mode = rejectionMode();
    const ownsExit = alone && mode === undefined && !watching();
    const flush = s.monitorTurn ? undefined : deliver(reason, 'unhandledRejection', ownsExit);

    if (!alone) return;

    if (mode === undefined) {
      try {
        printLikeBun(reason);
      } catch {
        // stderr closed: the exit still happens.
      }

      if (ownsExit) exitAfter(flush);
    } else if (mode === 'warn-with-error-code') {
      warnLikeBun(reason);

      if (process.exitCode === undefined) process.exitCode = 1;
    }
  });

  // Follow the app's listeners coming and going: one added later takes over.
  s.onNewListener = mark((event: string | symbol, listener: Listener) => {
    if (isOurs(listener)) return;

    if (event === 'unhandledRejection') sync({ rejections: 1 });
    else if (event === 'uncaughtException') sync({ exceptions: 1 });
  });
  s.onRemoveListener = mark((event: string | symbol, listener: Listener) => {
    if (!isOurs(listener) && (event === 'unhandledRejection' || event === 'uncaughtException'))
      sync();
  });

  return s;
}

/**
 * Adds or removes the process listeners to match what the registered apps record.
 * `adding`: an app listener about to be added (newListener runs before it is).
 */
function sync(adding: { rejections?: number; exceptions?: number } = {}): void {
  const exceptions = state.recorders.some((r) => r.recorder.exceptions || r.recorder.rejections);
  const recordsExceptions = state.recorders.some((r) => r.recorder.exceptions);
  const rejections = state.recorders.some((r) => r.recorder.rejections);
  const mode = rejectionMode();
  const appRejectionListeners = others() + (adding.rejections ?? 0);
  const listener =
    rejections && mode !== 'strict' && (mode !== 'throw' || appRejectionListeners > 0);
  // Bun raises a rejection as an uncaught exception (strict, or throw with no rejection
  // listener of the app's): an app recording only rejections needs the exit taken too, or
  // the process ends before the span's export.
  const raised = mode === 'strict' || (mode === 'throw' && appRejectionListeners === 0);
  const exceptionListener =
    (recordsExceptions || (rejections && raised)) &&
    appListeners('uncaughtException') + (adding.exceptions ?? 0) === 0;
  const tracking = recordsExceptions || (rejections && (mode === 'throw' || mode === 'strict'));

  if (exceptionListener !== state.exceptionListening) {
    if (exceptionListener) process.on('uncaughtException', state.onException);
    else process.off('uncaughtException', state.onException);

    state.exceptionListening = exceptionListener;
  }

  if (exceptions !== state.monitoring) {
    if (exceptions) process.on('uncaughtExceptionMonitor', state.onMonitor);
    else process.off('uncaughtExceptionMonitor', state.onMonitor);

    state.monitoring = exceptions;
  }

  if (listener !== state.listening) {
    if (listener) process.prependListener('unhandledRejection', state.onRejection);
    else process.off('unhandledRejection', state.onRejection);

    state.listening = listener;
  }

  if (tracking !== state.tracking) {
    if (tracking) {
      process.on('newListener', state.onNewListener);
      process.on('removeListener', state.onRemoveListener);
    } else {
      process.off('newListener', state.onNewListener);
      process.off('removeListener', state.onRemoveListener);
    }

    state.tracking = tracking;
  }
}

/** Records the errors that escape to the process for an app, until the returned function is called. */
export function watchUnhandledErrors(
  instrumentation: Instrumentation,
  recorder: UnhandledRecorder,
): () => void {
  const entry = { instrumentation, recorder };

  state.recorders.push(entry);
  sync();

  return () => {
    const at = state.recorders.indexOf(entry);

    if (at < 0) return;

    state.recorders.splice(at, 1);
    sync();
  };
}
