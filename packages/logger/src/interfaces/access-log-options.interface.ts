import type { LogLevel } from '../logger.constants';

export interface HttpAccessLogOptions {
  /** Paths not logged: exact, or ending in `/*` for a prefix, or a RegExp. Default: health and metrics. */
  skip?: Array<string | RegExp>;
  /** Log the user agent. Default false (it reads the request headers). */
  userAgent?: boolean;
  /** Log the response size from its Content-Length when it has one. Default false. */
  bytes?: boolean;
  /** Level for 2xx/3xx. Default `'info'` (4xx are `warn`, 5xx `error`). */
  level?: LogLevel;
}

export interface CallAccessLogOptions {
  /** Level for calls that succeeded. Default `'info'` (`'debug'` for scheduled ticks). */
  level?: LogLevel;
}

/**
 * Which calls get a line when they end. HTTP requests, microservice messages and queue jobs
 * are logged by default; events, scheduled ticks and CQRS handlers (often many and noisy)
 * are not.
 */
export interface AccessLogOptions {
  http?: HttpAccessLogOptions | boolean;
  /** Microservice request-response messages. */
  rpc?: CallAccessLogOptions | boolean;
  /** Microservice events. */
  events?: CallAccessLogOptions | boolean;
  /** Queue jobs. */
  jobs?: CallAccessLogOptions | boolean;
  /** Scheduled (cron, interval, timeout) runs. */
  schedule?: CallAccessLogOptions | boolean;
  /** CQRS commands, queries and events. */
  cqrs?: CallAccessLogOptions | boolean;
}
