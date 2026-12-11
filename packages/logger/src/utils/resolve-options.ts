import type {
  AccessLogOptions,
  CallAccessLogOptions,
} from '../interfaces/access-log-options.interface';
import type { LoggerModuleOptions } from '../interfaces/logger-module-options.interface';
import type {
  ResolvedAccessLog,
  ResolvedLoggerOptions,
  ResolvedRedact,
  ResolvedRequestId,
} from '../interfaces/resolved-logger-options.interface';
import {
  DEFAULT_ACCESS_SKIP,
  DEFAULT_BUFFER,
  DEFAULT_CENSOR,
  DEFAULT_LIMITS,
  DEFAULT_REDACT_PATHS,
  LEVELS,
  type LogLevel,
  SAFE_REQUEST_ID,
} from '../logger.constants';
import { pathMatcher } from './path-matcher';
import { requestUuid } from './request-ids';

function isLevel(value: unknown): value is LogLevel {
  return typeof value === 'string' && Object.hasOwn(LEVELS, value);
}

function level(value: unknown, where: string): LogLevel {
  if (!isLevel(value))
    throw new Error(`LoggerModule: ${where} must be one of ${Object.keys(LEVELS).join(', ')}`);

  return value;
}

/**
 * Whether the destination is a terminal (pretty output and colours default on): stdout or
 * stderr when that stream is one, a writable that says it is (`isTTY`); never a file.
 */
function isTty(destination: LoggerModuleOptions['destination']): boolean {
  const d = destination ?? 'stdout';

  if (d === 'stdout') return process.stdout.isTTY === true;

  if (d === 'stderr') return process.stderr.isTTY === true;

  return typeof d === 'object' && d !== null && (d as { isTTY?: unknown }).isTTY === true;
}

/** Whether the destination is the process's own output (stdout or stderr). */
function isStd(destination: LoggerModuleOptions['destination']): boolean {
  return destination === undefined || destination === 'stdout' || destination === 'stderr';
}

function redactOf(input: LoggerModuleOptions['redact']): ResolvedRedact | undefined {
  if (input === false) return undefined;

  const o = Array.isArray(input) ? { paths: input } : (input ?? {});

  return {
    paths: [...DEFAULT_REDACT_PATHS, ...(o.paths ?? [])],
    keys: o.keys ?? true,
    messages: o.messages ?? true,
    censor: o.censor ?? DEFAULT_CENSOR,
  };
}

function requestIdOf(input: LoggerModuleOptions['requestId']): ResolvedRequestId | undefined {
  if (input === false) return undefined;

  const o = input ?? {};

  return {
    header: (o.header ?? 'x-request-id').toLowerCase(),
    trustIncoming: o.trustIncoming,
    validate: o.validate ?? ((id) => SAFE_REQUEST_ID.test(id)),
    generate: o.generate ?? requestUuid,
    echo: o.echo ?? false,
  };
}

function callLog(
  input: CallAccessLogOptions | boolean | undefined,
  byDefault: boolean,
  defaultLevel: LogLevel,
  where: string,
): { level: number } | undefined {
  if (input === false || (input === undefined && !byDefault)) return undefined;

  const o = typeof input === 'object' ? input : {};
  const name = level(o.level ?? defaultLevel, `accessLog.${where}.level`);

  // 'silent': no such lines at all (it isn't a level a line can be written at).
  return name === 'silent' ? undefined : { level: LEVELS[name] };
}

function accessLogOf(input: AccessLogOptions | boolean | undefined): ResolvedAccessLog {
  if (input === false) return {};

  const o: AccessLogOptions = typeof input === 'object' ? input : {};
  const out: ResolvedAccessLog = {};
  const h = typeof o.http === 'object' ? o.http : {};

  if (o.http !== false && h.level !== 'silent') {
    out.http = {
      skip: pathMatcher(h.skip ?? DEFAULT_ACCESS_SKIP),
      userAgent: h.userAgent ?? false,
      bytes: h.bytes ?? false,
      level: LEVELS[level(h.level ?? 'info', 'accessLog.http.level')],
    };
  }

  out.rpc = callLog(o.rpc, true, 'info', 'rpc');
  out.events = callLog(o.events, false, 'info', 'events');
  out.jobs = callLog(o.jobs, true, 'info', 'jobs');
  out.schedule = callLog(o.schedule, false, 'debug', 'schedule');
  out.cqrs = callLog(o.cqrs, false, 'debug', 'cqrs');

  return out;
}

function positive(value: number | undefined, fallback: number, where: string): number {
  if (value === undefined) return fallback;

  if (!(typeof value === 'number' && value > 0))
    throw new Error(`LoggerModule: ${where} must be a positive number`);

  return value;
}

/** Validates LoggerModule options and fills in defaults. */
export function resolveOptions(options: LoggerModuleOptions = {}): ResolvedLoggerOptions {
  const envLevel = process.env.LOG_LEVEL;
  const format = options.format ?? 'auto';

  if (format !== 'auto' && format !== 'json' && format !== 'pretty')
    throw new Error("LoggerModule: format must be 'pretty', 'json' or 'auto'");

  const pretty =
    format === 'pretty' ||
    (format === 'auto' &&
      (isTty(options.destination) ||
        (isStd(options.destination) && process.env.NODE_ENV !== 'production')));
  const limits = { ...DEFAULT_LIMITS };

  for (const [k, v] of Object.entries(options.limits ?? {}))
    limits[k as keyof typeof limits] = positive(v, limits[k as keyof typeof limits], `limits.${k}`);

  const buffer =
    options.buffer === false
      ? false
      : {
          size: positive(options.buffer?.size, DEFAULT_BUFFER.size, 'buffer.size'),
          maxBuffered: positive(
            options.buffer?.maxBuffered,
            DEFAULT_BUFFER.maxBuffered,
            'buffer.maxBuffered',
          ),
          flushInterval: positive(
            options.buffer?.flushInterval,
            DEFAULT_BUFFER.flushInterval,
            'buffer.flushInterval',
          ),
        };

  return {
    level: options.level ? level(options.level, 'level') : isLevel(envLevel) ? envLevel : 'info',
    format: pretty ? 'pretty' : 'json',
    base: { ...options.base },
    redact: redactOf(options.redact),
    destination: options.destination ?? 'stdout',
    timestamp: options.timestamp ?? 'iso',
    colors: options.colors ?? (isTty(options.destination) && !process.env.NO_COLOR),
    limits,
    buffer,
    serializers: { ...options.serializers },
    requestId: requestIdOf(options.requestId),
    accessLog: accessLogOf(options.accessLog),
    frameworkLogs: options.frameworkLogs ?? true,
  };
}
