import type { LogLevel } from '../logger.constants';
import type { LogDestination } from './log-destination.interface';
import type { LogBufferOptions, LogLimits } from './logger-module-options.interface';

export interface ResolvedRedact {
  paths: string[];
  keys: boolean;
  messages: boolean;
  censor: string;
}

export interface ResolvedRequestId {
  header: string;
  /** Undefined: messages' and jobs' ids are trusted, HTTP requests' aren't. */
  trustIncoming: boolean | undefined;
  validate: (id: string) => boolean;
  /** New ids; given the call's start in epoch ms (the default generator uses it). */
  generate: (nowMs: number) => string;
  echo: boolean;
}

export interface ResolvedAccessLog {
  http?: { skip: (path: string) => boolean; userAgent: boolean; bytes: boolean; level: number };
  rpc?: { level: number };
  events?: { level: number };
  jobs?: { level: number };
  schedule?: { level: number };
  cqrs?: { level: number };
}

/** LoggerModule's options with every default filled in. */
export interface ResolvedLoggerOptions {
  level: LogLevel;
  format: 'pretty' | 'json';
  base: Record<string, unknown>;
  redact: ResolvedRedact | undefined;
  destination: LogDestination;
  timestamp: 'iso' | 'epoch';
  colors: boolean;
  limits: LogLimits;
  buffer: LogBufferOptions | false;
  serializers: Record<string, (value: unknown) => unknown>;
  requestId: ResolvedRequestId | undefined;
  accessLog: ResolvedAccessLog;
  frameworkLogs: boolean;
}
