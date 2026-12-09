import { appLogger } from '@bunavel/core/internal';
import type { PubSubLogger } from '../interfaces/pubsub-logger.interface';

export const consoleLogger: PubSubLogger = {
  warn: (m) => console.warn(`[bunavel:redis] ${m}`),
  error: (m, e) => console.error(`[bunavel:redis] ${m}`, e),
};

/** The app's LoggerModule (context bunavel:redis) when it has one, else the console. */
export const defaultLogger = (): PubSubLogger => appLogger('bunavel:redis', consoleLogger);
