import type { FrameworkLogger, FrameworkLoggerFactory } from '@bunavel/core/internal';
import type { Logger } from '../logger';
import { LEVELS } from '../logger.constants';

/**
 * Loggers for bunavel's own packages (`bunavel:queue`, `bunavel:microservices`...): their
 * `(message, error?)` calls become lines of this logger, the error as `err` whatever it is.
 */
export class FrameworkLoggers implements FrameworkLoggerFactory {
  private readonly cache = new Map<string, FrameworkLogger>();

  constructor(private readonly root: Logger) {}

  forContext(context: string): FrameworkLogger {
    let logger = this.cache.get(context);

    if (!logger) {
      const child = this.root.child(context);
      const at =
        (level: number) =>
        (message: string, error?: unknown): void =>
          child.write(level, { msg: message, err: error === '' ? undefined : error });

      logger = {
        debug: at(LEVELS.debug),
        log: at(LEVELS.info),
        warn: at(LEVELS.warn),
        error: at(LEVELS.error),
      };
      this.cache.set(context, logger);
    }

    return logger;
  }
}
