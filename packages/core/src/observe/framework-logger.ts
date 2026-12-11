import { currentModuleRef } from '../di/injector';
import type { ModuleRef } from '../di/module-ref';
import type { FrameworkLogger } from '../interfaces/call-observer.interface';
import { Instrumentation } from './instrumentation';
import { currentObservedCall } from './observed-call';

/** A package's console logger: the methods it has (a missing one goes to another, debug nowhere). */
type Fallback = Partial<FrameworkLogger>;

const noop = (): void => {};

/** The instrumentation of the app `ref` belongs to. */
export function instrumentationOf(ref: ModuleRef | null | undefined): Instrumentation | undefined {
  return ref?.container.instrumentation;
}

/**
 * The logger a package writes through when the app passed none: the app's LoggerModule
 * (looked up on every call, so one set up later still takes over), else `fallback`, the
 * package's console logger as before. A throwing logger loses its line, nothing else.
 */
export function frameworkLogger(
  source: () => Instrumentation | undefined,
  context: string,
  fallback: Fallback,
): FrameworkLogger {
  const pick = (level: keyof FrameworkLogger) => {
    const logger = source()?.logger?.forContext(context);

    if (logger) return logger[level].bind(logger);

    const own = fallback[level];

    if (own) return own.bind(fallback);

    // A console logger without debug() dropped debug lines; keep doing so.
    if (level === 'debug') return noop;

    const other = fallback.log ?? fallback.warn ?? fallback.error;

    return other ? other.bind(fallback) : noop;
  };

  const method =
    (level: keyof FrameworkLogger) =>
    (message: string, error?: unknown): void => {
      try {
        if (error === undefined) pick(level)(message);
        else pick(level)(message, error);
      } catch {}
    };

  return {
    debug: method('debug'),
    log: method('log'),
    warn: method('warn'),
    error: method('error'),
  };
}

/**
 * A package's default logger, made where it has no ModuleRef at hand: inside a provider's
 * construction it follows that app; elsewhere (options resolved by forRoot(), an object built
 * by hand) the app of the current call, else the latest app with observers.
 */
export function appLogger(context: string, fallback: Fallback): FrameworkLogger {
  const logger = frameworkLogger(instrumentationHere(), context, fallback);

  // Made outside any app (options resolved by forRoot()): bindLoggerOption() ties it to one.
  if (!currentModuleRef())
    Object.defineProperty(logger, REBIND, {
      value: (app: ModuleRef) => frameworkLogger(() => instrumentationOf(app), context, fallback),
    });

  return logger;
}

/**
 * The instrumentation of the app an object being built belongs to, looked up when called:
 * inside a provider's construction, that app's; elsewhere the current call's app, else the
 * latest app with observers.
 */
export function instrumentationHere(): () => Instrumentation | undefined {
  const ref = currentModuleRef();

  return ref
    ? () => instrumentationOf(ref)
    : () => currentObservedCall()?.instrumentation ?? Instrumentation.latest;
}

const REBIND = Symbol('bunavel:appLogger.rebind');

/**
 * @internal Options whose `logger` is a default made outside any app (by forRoot(), before
 * the app exists), with that logger bound to `ref`'s app: two apps in one process each log
 * through their own LoggerModule, not whichever was created last. Anything else as is.
 */
export function bindLoggerOption<T extends { logger?: unknown }>(options: T, ref: ModuleRef): T {
  const rebind = (options.logger as { [REBIND]?: (app: ModuleRef) => FrameworkLogger } | null)?.[
    REBIND
  ];

  return rebind ? { ...options, logger: rebind(ref) } : options;
}

/**
 * @internal An options provider's factory, with a default logger (see bindLoggerOption())
 * bound to the app the provider is built in.
 */
export function boundToApp<T extends { logger?: unknown }>(
  factory: (...deps: never[]) => T | Promise<T>,
): (...deps: never[]) => T | Promise<T> {
  return (...deps: never[]) => {
    // Read before the factory runs: an async one would lose it at its first await.
    const ref = currentModuleRef();
    const options = factory(...deps);

    if (!ref) return options;

    return options instanceof Promise
      ? options.then((o) => bindLoggerOption(o, ref))
      : bindLoggerOption(options, ref);
  };
}
