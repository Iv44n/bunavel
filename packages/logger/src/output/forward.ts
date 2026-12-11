import type { LoggerLike } from '../interfaces/log-destination.interface';
import { put } from '../format/values';
import type { LineFormatter } from '../interfaces/line-formatter.interface';
import type { LogRecord } from '../interfaces/log-record.interface';
import type { LevelName } from '../logger.constants';

/** pino and its look-alikes take `(fields, msg)` and have child() and levels or bindings(). */
function isPinoLike(target: LoggerLike): boolean {
  const t = target as unknown as Record<string, unknown>;

  return typeof t.child === 'function' && ('levels' in t || typeof t.bindings === 'function');
}

/** Console methods by level: console.trace() prints a stack, so trace lines go to debug(). */
const CONSOLE_METHOD: Record<LevelName, 'debug' | 'info' | 'warn' | 'error'> = {
  trace: 'debug',
  debug: 'debug',
  info: 'info',
  warn: 'warn',
  error: 'error',
  fatal: 'error',
};

/**
 * Hands records to another logger: pino-like ones get `(fields, msg)` with `context`, `err`
 * and the fields merged (their own formatting and transport take over); console-like ones get
 * the line our formatter made, without its newline.
 */
export function forwarder(target: LoggerLike, formatter: LineFormatter): (rec: LogRecord) => void {
  if (isPinoLike(target)) {
    return (rec) => {
      const fn = (target[rec.level] ?? target.info) as (o: object, m: string) => void;
      const obj: Record<string, unknown> =
        rec.context === undefined ? {} : { context: rec.context };

      // put(): a `__proto__` field stays a field.
      for (const k of Object.keys(rec.fields ?? {})) put(obj, k, rec.fields[k]);

      if (rec.err !== undefined) obj.err = rec.err;

      fn.call(target, obj, rec.msg);
    };
  }

  return (rec) => {
    const method = CONSOLE_METHOD[rec.level];
    const fn = (target[method] ?? target.info) as (line: string) => void;

    fn.call(target, formatter.format(rec).slice(0, -1));
  };
}
