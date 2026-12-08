import type { CqrsLogger } from './cqrs-logger.interface';

export interface CqrsModuleOptions {
  /**
   * Where unhandled exceptions go when nothing subscribes to the UnhandledExceptionBus
   * (and where a throwing subscriber, a shutdown timeout or a long saga queue is
   * reported). Default: `console`.
   */
  logger?: CqrsLogger;
  /**
   * Max ms to wait on shutdown for event handlers, saga commands and events still queued
   * for sagas. Default 10_000.
   */
  shutdownTimeout?: number;
  /**
   * A saga's queue is unbounded; when it reaches this many waiting events a warning is
   * logged (again only after it drained below). Default 10_000; `Infinity` turns it off.
   */
  sagaQueueWarnAt?: number;
}
