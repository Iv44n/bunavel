import type { LogRecord } from './log-record.interface';

/** Turns a sanitized record into one output line (newline included). */
export interface LineFormatter {
  format(record: LogRecord): string;
}
