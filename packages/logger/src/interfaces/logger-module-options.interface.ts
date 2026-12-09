import type { ModuleImport, Token } from '@bunavel/core';
import type { LogLevel } from '../logger.constants';
import type { AccessLogOptions } from './access-log-options.interface';
import type { LogDestination } from './log-destination.interface';
import type { RedactOptions } from './redact-options.interface';
import type { RequestIdOptions } from './request-id-options.interface';

export type LogFormat = 'pretty' | 'json' | 'auto';

export interface LoggerModuleOptions {
  /** Lowest level written. Default: `LOG_LEVEL` from the environment, else `'info'`. */
  level?: LogLevel;
  /**
   * `'json'`: one JSON object per line. `'pretty'`: colours, aligned levels, stacks.
   * `'auto'` (default): pretty on a TTY or when NODE_ENV isn't `production`, JSON otherwise.
   */
  format?: LogFormat;
  /** Fields on every line (`{ service: 'billing' }`). */
  base?: Record<string, unknown>;
  /**
   * Field paths to censor (`'req.headers.authorization'`, `'*.password'`), plus any key that
   * names a secret, and credentials in messages and error texts. An array is `{ paths }`;
   * `false` turns redaction off.
   */
  redact?: RedactOptions | string[] | false;
  /** Where lines go. Default `'stdout'`. */
  destination?: LogDestination;
  /** JSON `time`: an ISO string (default) or epoch milliseconds. */
  timestamp?: 'iso' | 'epoch';
  /** Pretty output colours. Default: on for a TTY, off with NO_COLOR. */
  colors?: boolean;
  /** Truncation limits for strings, arrays, objects, depth and error causes. */
  limits?: Partial<LogLimits>;
  /**
   * Buffering: lines are written in batches (every `flushInterval` ms or `size` characters),
   * and a slow destination drops lines past `maxBuffered` (counted and reported) instead of
   * growing memory. `false` writes every line at once.
   */
  buffer?: Partial<LogBufferOptions> | false;
  /** Turn a field's value into what is logged, by key (`user: (u) => ({ id: u.id })`). */
  serializers?: Record<string, (value: unknown) => unknown>;
  /** Request ids for HTTP requests, messages and jobs. `false` leaves ids to `requestId()`. */
  requestId?: RequestIdOptions | false;
  /** Access logs for requests, messages and jobs. `false` turns all off. */
  accessLog?: AccessLogOptions | boolean;
  /**
   * Route bunavel's own packages (queue, microservices, cqrs...) through this logger when
   * they weren't given one. Default true.
   */
  frameworkLogs?: boolean;
}

export interface LogLimits {
  maxStringLength: number;
  maxArrayLength: number;
  maxKeys: number;
  maxDepth: number;
  maxCauses: number;
}

export interface LogBufferOptions {
  size: number;
  maxBuffered: number;
  flushInterval: number;
}

export interface LoggerModuleAsyncOptions {
  imports?: ModuleImport[];
  inject?: Token[];
  useFactory: (...deps: never[]) => LoggerModuleOptions | Promise<LoggerModuleOptions>;
}
