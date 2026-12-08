import { InjectionToken } from '@bunavel/core';
import type { CqrsLogger } from './interfaces/cqrs-logger.interface';
import type { CqrsModuleOptions } from './interfaces/cqrs-module-options.interface';

/**
 * Phantom keys carrying a command's or query's result type. Never set at runtime: they
 * let `execute()` infer what a `Command<T>` or `Query<T>` resolves to, and keep a command
 * off the QueryBus (and a query off the CommandBus).
 */
export const COMMAND_RESULT: unique symbol = Symbol('bunavel:cqrs:command-result');
export const QUERY_RESULT: unique symbol = Symbol('bunavel:cqrs:query-result');

export const COMMAND_HANDLER = Symbol.for('bunavel:cqrs:command-handler');
export const QUERY_HANDLER = Symbol.for('bunavel:cqrs:query-handler');
export const EVENTS_HANDLER = Symbol.for('bunavel:cqrs:events-handler');
export const SAGAS = Symbol.for('bunavel:cqrs:sagas');

export const CQRS_OPTIONS = new InjectionToken<CqrsModuleOptions>('CQRS_OPTIONS');

/** @internal Set by the explorer: discovers handlers before an early dispatch. */
export const BEFORE_DISPATCH = Symbol('bunavel:cqrs:before-dispatch');

export const consoleLogger: CqrsLogger = {
  error: (m, e) =>
    e === undefined
      ? console.error(`[bunavel:cqrs] ${m}`)
      : console.error(`[bunavel:cqrs] ${m}`, e),
  warn: (m) => console.warn(`[bunavel:cqrs] ${m}`),
};

export const DEFAULT_SHUTDOWN_TIMEOUT = 10_000;
/** A saga's queue length that logs a warning (once each time it is reached). */
export const DEFAULT_SAGA_QUEUE_WARN_AT = 10_000;
