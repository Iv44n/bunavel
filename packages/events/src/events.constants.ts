import type { EventsLogger } from './interfaces/events-logger.interface';
import type { Entry } from './interfaces/listener-entry.interface';

export const LISTENERS = Symbol.for('bunavel:event-listeners');

export const consoleLogger: EventsLogger = {
  error: (m, e) => console.error(`[bunavel:events] ${m}`, e),
};

export const NONE: readonly Entry[] = Object.freeze([]);
/** Cached wildcard resolutions are dropped past this many distinct names. */
export const MAX_CACHED = 1000;

/** @internal Set by the explorer: discovers `@OnEvent` methods before an early emit. */
export const BEFORE_EMIT = Symbol('bunavel:events:before-emit');
