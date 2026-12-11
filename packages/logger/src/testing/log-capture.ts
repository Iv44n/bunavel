import type { LogRecord } from '../interfaces/log-record.interface';
import type { LoggerModuleOptions } from '../interfaces/logger-module-options.interface';
import { Logger } from '../logger';
import { LEVELS, type LevelName } from '../logger.constants';

type Match = string | RegExp | ((record: LogRecord) => boolean);

function matcher(match: Match): (r: LogRecord) => boolean {
  if (typeof match === 'function') return match;

  if (typeof match === 'string') return (r) => r.msg.includes(match);

  return (r) => match.test(r.msg);
}

/**
 * The records a logger writes, as they are output (sanitized and redacted), for assertions:
 *
 *   const logs = captureLogs(app.get(Logger));
 *   await app.handle('/users/1');
 *   expect(logs.find('GET /users/1')?.fields.status).toBe(200);
 */
export class LogCapture {
  readonly records: LogRecord[] = [];
  private readonly untap: () => void;

  constructor(private readonly logger: Logger) {
    const tap = (rec: LogRecord) => void this.records.push(rec);

    logger.core.taps.add(tap);
    this.untap = () => logger.core.taps.delete(tap);
  }

  /** The first record whose message contains `match` (or matches the RegExp or predicate). */
  find(match: Match): LogRecord | undefined {
    return this.records.find(matcher(match));
  }

  filter(match: Match): LogRecord[] {
    return this.records.filter(matcher(match));
  }

  /** Records at `level` or above. */
  atLeast(level: LevelName): LogRecord[] {
    return this.records.filter((r) => r.levelValue >= LEVELS[level]);
  }

  /** Every record as the logger's formatter writes it. */
  text(): string {
    return this.records.map((r) => this.logger.core.formatter.format(r)).join('');
  }

  clear(): void {
    this.records.length = 0;
  }

  /** Stops capturing. */
  stop(): void {
    this.untap();
  }
}

/** Captures what `logger` (and its children) write from now on. */
export function captureLogs(logger: Logger): LogCapture {
  return new LogCapture(logger);
}

/**
 * A logger that writes nowhere and captures everything (level `trace` unless given), for
 * unit tests: `const { logger, logs } = createTestLogger();`.
 */
export function createTestLogger(options: LoggerModuleOptions = {}): {
  logger: Logger;
  logs: LogCapture;
} {
  const logger = Logger.create({
    level: 'trace',
    format: 'json',
    ...options,
    destination: options.destination ?? { write: () => {} },
  });

  return { logger, logs: captureLogs(logger) };
}

/** LoggerModule options for a test app: nothing printed, level `trace`. Capture with captureLogs(app.get(Logger)). */
export function testLoggerOptions(options: LoggerModuleOptions = {}): LoggerModuleOptions {
  return { level: 'trace', format: 'json', destination: { write: () => {} }, ...options };
}
