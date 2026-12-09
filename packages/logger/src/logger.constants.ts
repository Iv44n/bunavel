import { InjectionToken } from '@bunavel/core';
import type { ResolvedLoggerOptions } from './interfaces/resolved-logger-options.interface';

export const LOGGER_OPTIONS = new InjectionToken<ResolvedLoggerOptions>('LOGGER_OPTIONS');

export const LEVELS = {
  trace: 10,
  debug: 20,
  info: 30,
  warn: 40,
  error: 50,
  fatal: 60,
  silent: Infinity,
} as const;

/** Level names by value, for records. */
export const LEVEL_NAMES: Record<number, LevelName> = {
  10: 'trace',
  20: 'debug',
  30: 'info',
  40: 'warn',
  50: 'error',
  60: 'fatal',
};

export type LogLevel = keyof typeof LEVELS;
export type LevelName = Exclude<LogLevel, 'silent'>;

export const DEFAULT_LIMITS = {
  /** Longer strings are cut, with a note of how much was dropped. */
  maxStringLength: 10_000,
  /** Array items past this are summarized. */
  maxArrayLength: 100,
  /** Object keys past this are summarized. */
  maxKeys: 100,
  /** Deeper values print as `[Object]` / `[Array]`. */
  maxDepth: 8,
  /** Error `cause` links followed (AggregateError `errors` included). */
  maxCauses: 8,
};

export const DEFAULT_BUFFER = {
  /** Buffered characters that trigger a write. */
  size: 64 * 1024,
  /** Buffered characters kept while the destination is slow; beyond, lines are dropped (counted). */
  maxBuffered: 8 * 1024 * 1024,
  /** A partial buffer is written after this many ms. */
  flushInterval: 50,
};

/** Paths redacted by default, besides any key that names a secret. */
export const DEFAULT_REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["proxy-authorization"]',
  'req.headers["x-api-key"]',
  'res.headers["set-cookie"]',
];

export const DEFAULT_CENSOR = '[redacted]';

/** Access logs skip these paths by default (health checks, scrapes). */
export const DEFAULT_ACCESS_SKIP = ['/health', '/health/*', '/metrics', '/favicon.ico'];

/** An incoming request id is used when it matches this (as `requestId()` checks it). */
export const SAFE_REQUEST_ID = /^[\w.:/+=@~-]{1,128}$/;
