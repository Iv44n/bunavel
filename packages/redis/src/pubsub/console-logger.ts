import type { PubSubLogger } from '../interfaces/pubsub-logger.interface';

export const consoleLogger: PubSubLogger = {
  warn: (m) => console.warn(`[bunavel:redis] ${m}`),
  error: (m, e) => console.error(`[bunavel:redis] ${m}`, e),
};
