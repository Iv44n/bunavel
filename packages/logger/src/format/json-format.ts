import type { LogRecord } from '../interfaces/log-record.interface';
import type { LineFormatter } from '../interfaces/line-formatter.interface';
import { isoTime } from '../utils/iso-time';
import { jsonValue, quote } from './json-text';

/**
 * One JSON object per line, keys in a stable order: `time`, `level`, `context`, `msg`, the
 * fields (request id and trace ids first), then `err`. Records arrive sanitized, so every
 * part is written directly (JSON.stringify only for nested values).
 */
export class JsonFormatter implements LineFormatter {
  constructor(private readonly timestamp: 'iso' | 'epoch') {}

  /** `{"time":…,"level":"…"` for a line written now. */
  head(time: number, level: string): string {
    const t = this.timestamp === 'iso' ? `"${isoTime(time)}"` : String(time);

    return `{"time":${t},"level":"${level}"`;
  }

  format(rec: LogRecord): string {
    let line = this.head(rec.time, rec.level);

    if (rec.context !== undefined) line += `,"context":${quote(rec.context)}`;

    line += `,"msg":${quote(rec.msg)}`;
    const fields = rec.fields;

    for (const key in fields) line += `,${quote(key)}:${jsonValue(fields[key])}`;

    if (rec.err !== undefined) line += `,"err":${JSON.stringify(rec.err)}`;

    return `${line}}\n`;
  }
}
