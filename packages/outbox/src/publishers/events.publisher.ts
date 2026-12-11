import type { OutboxMessage } from '../interfaces/outbox-message.interface';
import type { OutboxPublisherFactory } from '../interfaces/outbox-publisher.interface';
import { loadEvents } from '../utils/peers';

export interface EventsPublisherOptions {
  /** Event name. Default: the topic. */
  event?: (message: OutboxMessage) => string;
  /** What listeners get. Default: the payload. */
  payload?: (message: OutboxMessage) => unknown;
}

/**
 * Emit on `@bunavel/events`' EventEmitter (loaded at boot, only when used) with
 * `emitAsync()`, after commit: `@OnEvent` listeners run with the payload and the relay
 * waits for them. A listener's failure retries the message only when it is registered with
 * `suppressErrors: false` (the default logs and swallows it). Retries call every listener
 * again, so listeners should be idempotent; for exactly-once handlers with inboxes, use
 * `@OnOutboxMessage` instead.
 */
export function eventsPublisher(options: EventsPublisherOptions = {}): OutboxPublisherFactory {
  const { event, payload } = options;

  return {
    kind: 'events',
    async create(resolve) {
      const { EventEmitter } = await loadEvents();
      const emitter = resolve(EventEmitter);

      if (!emitter) throw new Error('eventsPublisher: EventsModule is not registered');

      return {
        async publish(message) {
          await emitter.emitAsync(
            event ? event(message) : message.topic,
            payload ? payload(message) : message.payload,
          );
        },
      };
    },
  };
}
