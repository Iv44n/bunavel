import { InjectionToken } from '@bunavel/core';
import type { LocksLogger } from './interfaces/locks-logger.interface';
import type { ResolvedLocksOptions } from './interfaces/resolved-locks-options.interface';

export const LOCKS_OPTIONS = new InjectionToken<ResolvedLocksOptions>('LOCKS_OPTIONS');

export const LOCKED = Symbol.for('bunavel:locks:methods');
export const LEADER = Symbol.for('bunavel:locks:leader');

/** setTimeout's limit; longer delays fire at once, so they are chained. */
export const MAX_TIMER_MS = 2 ** 31 - 1;

const consoleLogger: LocksLogger = {
  debug: (m) => console.debug(`[bunavel:locks] ${m}`),
  warn: (m, e) =>
    e === undefined
      ? console.warn(`[bunavel:locks] ${m}`)
      : console.warn(`[bunavel:locks] ${m}`, e),
  error: (m, e) => console.error(`[bunavel:locks] ${m}`, e),
};

/** @internal */
export const defaultLogger = consoleLogger;
