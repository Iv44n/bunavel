import type { PubSubLogger } from '../interfaces/pubsub-logger.interface';
import type { RedisJsonHandler, RedisMessageHandler } from '../redis.types';

/** A message handler that parses each message as JSON; invalid JSON is logged and skipped. */
export function jsonHandler<T>(
  handler: RedisJsonHandler<T>,
  logger: () => PubSubLogger,
): RedisMessageHandler {
  return (message, from) => {
    let value: T;

    try {
      value = JSON.parse(message) as T;
    } catch (error) {
      logger().error(`invalid JSON on "${from}"`, error);

      return;
    }

    return handler(value, from);
  };
}

/** publishJson()'s rejection for a value JSON can't hold. */
export const notJson = (channel: string): Promise<never> =>
  Promise.reject(new TypeError(`RedisPubSub.publishJson(${channel}): not JSON`));
