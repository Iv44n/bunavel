import { currentObservedCall } from '@bunavel/core/internal';
import type { LogParts } from './logger-core';
import { LoggerCore } from './logger-core';
import { LEVELS, type LogLevel } from './logger.constants';
import { parseArgs } from './utils/parse-args';
import { resolveOptions } from './utils/resolve-options';

/** A log method: console style (`'msg', fields`) or pino style (`fields, 'msg'`). */
export interface LogFn {
  (message: string, ...args: unknown[]): void;
  (fields: object, message?: string, ...args: unknown[]): void;
}

let fallback: Logger | undefined;

/**
 * The app's logger: `inject(Logger)`, `@InjectLogger('Context')`, or `logger.child({...})`.
 * Below the level, a call returns after one comparison: its arguments aren't looked at.
 * Lines written during a request, message or job carry its `requestId` (and trace ids with
 * telemetry) and whatever `logger.assign()` added there.
 */
export class Logger {
  // Bound to this logger: `promise.catch(log.error)` and `const { info } = log` work.
  readonly trace: LogFn;
  readonly debug: LogFn;
  readonly info: LogFn;
  /** `info`, for console-shaped interfaces. */
  readonly log: LogFn;
  readonly warn: LogFn;
  readonly error: LogFn;
  /** Writes, then flushes synchronously: for the last line before a crash. */
  readonly fatal: LogFn;
  private prepared: Record<string, unknown> | undefined;
  private preparedJson: string | undefined;
  private contextJson: string | undefined;

  /** @internal Built by LoggerModule (or `Logger.create()`), and by child(). */
  constructor(
    /** @internal */
    readonly core: LoggerCore,
    readonly context?: string,
    private readonly bindings?: Readonly<Record<string, unknown>>,
  ) {
    this.trace = method(this, LEVELS.trace);
    this.debug = method(this, LEVELS.debug);
    this.info = this.log = method(this, LEVELS.info);
    this.warn = method(this, LEVELS.warn);
    this.error = method(this, LEVELS.error);
    this.fatal = method(this, LEVELS.fatal);
  }

  /** A logger of its own, outside any module (scripts, tests): the same options as LoggerModule. */
  static create(options?: Parameters<typeof resolveOptions>[0]): Logger {
    return loggerOf(new LoggerCore(resolveOptions(options)));
  }

  /** @internal What `@InjectLogger()` uses when no LoggerModule is imported. */
  static fallback(): Logger {
    return (fallback ??= Logger.create());
  }

  /** The level of every logger of this module; settable at runtime. */
  get level(): LogLevel {
    return this.core.level;
  }

  set level(level: LogLevel) {
    this.core.level = level;
  }

  isLevelEnabled(level: LogLevel): boolean {
    return this.core.levelValue <= LEVELS[level];
  }

  /**
   * A logger whose lines carry `bindings` too. A string, or a `context` binding, sets the
   * context (`[UsersService]` in pretty output, `"context"` in JSON).
   */
  child(bindings: string | Record<string, unknown>): Logger {
    if (typeof bindings === 'string') return loggerOf(this.core, bindings, this.bindings);

    const { context, ...rest } = bindings;
    const merged = Object.keys(rest).length ? { ...this.bindings, ...rest } : this.bindings;

    return loggerOf(this.core, typeof context === 'string' ? context : this.context, merged);
  }

  /**
   * Adds fields to every line logged in the current request, message or job from now on
   * (`logger.assign({ userId })` in a guard). False outside one, where nothing changes.
   */
  assign(fields: Record<string, unknown>): boolean {
    const call = currentObservedCall();

    if (!call) return false;

    // Up to the request's (or message's, job's) root call: the fields show on every line of
    // it from now on, its access line included, not only inside the nested call (a span).
    for (let c: typeof call | undefined = call; c; c = c.parent) c.assign(fields);

    return true;
  }

  /** Writes what is buffered; resolves once the destination took it. */
  flush(): Promise<void> {
    return this.core.flush();
  }

  /** Lines written and dropped (a destination too slow to keep up, or failing). */
  get stats(): { written: number; dropped: number } {
    return { ...(this.core.sink?.stats ?? { written: 0, dropped: 0 }) };
  }

  /** @internal Writes already-parsed parts (framework loggers, access logs). */
  write(levelValue: number, parts: LogParts, call?: Parameters<LoggerCore['emit']>[4]): void {
    if (this.core.levelValue > levelValue) return;

    try {
      this.core.emit(levelValue, parts, this.context, this.fields(), call);
    } catch (error) {
      this.core.failed(levelValue, error);
    }
  }

  /** @internal Base fields and bindings as JSON (`,"k":v` each), made once. */
  fieldsJson(): string {
    return (this.preparedJson ??= this.core.preparedJson(this.fields()));
  }

  /** @internal The context, quoted for JSON. */
  quotedContext(): string {
    return (this.contextJson ??= JSON.stringify(this.context ?? ''));
  }

  /** @internal Base fields and bindings, sanitized once. */
  fields(): Record<string, unknown> {
    return (this.prepared ??= this.core.prepare(this.core.options.base, this.bindings));
  }
}

/**
 * A log method bound to `logger`. Below the level it returns after one comparison: its
 * arguments (`arguments`, not a rest parameter) are never read or copied. The whole path is
 * guarded: a throwing getter or a Proxy among the arguments costs the line, never throws.
 */
function method(logger: Logger, levelValue: number): LogFn {
  const core = logger.core;

  return function () {
    if (core.levelValue > levelValue) return;

    try {
      core.emit(
        levelValue,
        // oxlint-disable-next-line prefer-rest-params
        parseArgs(arguments),
        logger.context,
        logger.fields(),
        undefined,
        logger.fieldsJson(),
      );
    } catch (error) {
      core.failed(levelValue, error);
    }
  } as LogFn;
}

/** @internal A logger of `core` (LoggerModule's, `Logger.create()`'s, child()'s). */
export function loggerOf(
  core: LoggerCore,
  context?: string,
  bindings?: Readonly<Record<string, unknown>>,
): Logger {
  return new Logger(core, context, bindings);
}
