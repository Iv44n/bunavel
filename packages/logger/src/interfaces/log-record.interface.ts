import type { LevelName } from '../logger.constants';

/** One log line before it is formatted. Testing captures and logger-like destinations see these. */
export interface LogRecord {
  /** Epoch milliseconds. */
  time: number;
  level: LevelName;
  /** 10 (trace) to 60 (fatal). */
  levelValue: number;
  msg: string;
  context?: string;
  /** Fields, merged in order: base, child bindings, the call's (requestId, traceId, assigned), the line's own. */
  fields: Record<string, unknown>;
  /** The error passed to the call, if any (as passed; serialized on output). */
  err?: unknown;
}
