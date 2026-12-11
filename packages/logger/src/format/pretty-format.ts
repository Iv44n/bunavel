import type { LineFormatter } from '../interfaces/line-formatter.interface';
import type { LogRecord } from '../interfaces/log-record.interface';
import type { LevelName } from '../logger.constants';

const RESET = '\x1b[0m';
const DIM = '\x1b[2m';
const BOLD = '\x1b[1m';
const LEVEL_STYLE: Record<LevelName, string> = {
  trace: '\x1b[90m',
  debug: '\x1b[36m',
  info: '\x1b[32m',
  warn: '\x1b[33m',
  error: '\x1b[31m',
  fatal: '\x1b[41m\x1b[97m',
};
const LABEL: Record<LevelName, string> = {
  trace: 'TRACE',
  debug: 'DEBUG',
  info: 'INFO ',
  warn: 'WARN ',
  error: 'ERROR',
  fatal: 'FATAL',
};
const CONTEXT = '\x1b[33m';
const SIMPLE = /^[\w.:/@+-]{1,80}$/;

/**
 * For people: local time, a coloured level, `[context]`, the message, `key=value` fields
 * (objects through Bun.inspect), and errors with their stacks, causes and grouped errors.
 */
export class PrettyFormatter implements LineFormatter {
  constructor(private readonly colors: boolean) {}

  private paint(style: string, text: string): string {
    return this.colors ? `${style}${text}${RESET}` : text;
  }

  format(rec: LogRecord): string {
    const d = new Date(rec.time);
    const time = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
    let line = `${this.paint(DIM, time)} ${this.paint(LEVEL_STYLE[rec.level], LABEL[rec.level])}`;

    if (rec.context !== undefined) line += ` ${this.paint(CONTEXT, `[${rec.context}]`)}`;

    if (rec.msg) line += ` ${rec.levelValue >= 50 ? this.paint(BOLD, rec.msg) : rec.msg}`;

    for (const key in rec.fields)
      line += ` ${this.paint(DIM, `${key}=`)}${this.value(rec.fields[key])}`;

    if (rec.err !== undefined) line += `\n${this.error(rec.err, '  ')}`;

    return `${line}\n`;
  }

  private value(value: unknown): string {
    if (typeof value === 'string') return SIMPLE.test(value) ? value : JSON.stringify(value);

    if (value === null || typeof value !== 'object') return String(value);

    return Bun.inspect(value, { colors: this.colors, depth: 6, compact: true });
  }

  private error(err: unknown, indent: string): string {
    if (err === null || typeof err !== 'object') return `${indent}${String(err)}`;

    const e = err as Record<string, unknown>;
    const head =
      typeof e.stack === 'string' && e.stack.length > 0
        ? e.stack
        : `${String(e.type ?? 'Error')}: ${String(e.message ?? '')}`;
    let out = head
      .split('\n')
      .map((l, i) =>
        i === 0
          ? `${indent}${this.paint(LEVEL_STYLE.error, l)}`
          : `${indent}${this.paint(DIM, l.trimStart() ? `  ${l.trim()}` : l)}`,
      )
      .join('\n');
    const extra: Record<string, unknown> = {};
    let hasExtra = false;

    for (const key in e) {
      if (
        key === 'type' ||
        key === 'message' ||
        key === 'stack' ||
        key === 'cause' ||
        key === 'errors'
      )
        continue;

      extra[key] = e[key];
      hasExtra = true;
    }

    if (hasExtra)
      out += `\n${indent}  ${Bun.inspect(extra, { colors: this.colors, compact: true })}`;

    if (Array.isArray(e.errors))
      e.errors.forEach((inner, i) => {
        out += `\n${indent}  [${i}]\n${this.error(inner, `${indent}    `)}`;
      });

    if (e.cause !== undefined)
      out += `\n${indent}Caused by:\n${this.error(e.cause, `${indent}  `)}`;

    return out;
  }
}

function pad(n: number, width = 2): string {
  return String(n).padStart(width, '0');
}
