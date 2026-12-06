import type { EventsLogger } from './events-logger.interface';

export interface EventEmitterOptions {
  /**
   * Treat `*` (one segment) and `**` (any number of segments, including none) in
   * listener names as wildcards. Default `true` (Nest's default is `false`).
   */
  wildcard?: boolean;
  /** Segment delimiter for wildcards. Default `'.'`. */
  delimiter?: string;
  logger?: EventsLogger;
  /** Max ms to wait on shutdown for listeners still running. Default 10_000. */
  shutdownTimeout?: number;
}
