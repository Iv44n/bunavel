import type {
  OutboxPublisher,
  OutboxPublishFunction,
} from '../interfaces/outbox-publisher.interface';

/**
 * A publisher from a function (a webhook, Kafka, SNS...): resolve when the downstream
 * accepted the message, throw to retry. Pass `message.id` as its idempotency key and
 * `context.signal` to the call. `publishers: { hooks: fn }` does the same.
 */
export function functionPublisher(fn: OutboxPublishFunction): OutboxPublisher {
  if (typeof fn !== 'function') throw new TypeError('functionPublisher: pass a function');

  return { publish: (message, context) => fn(message, context) };
}
