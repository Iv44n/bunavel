import type { OutboxMessage } from '../interfaces/outbox-message.interface';
import type { OutboxPublisherFactory } from '../interfaces/outbox-publisher.interface';
import { loadInngest } from '../utils/peers';

export interface InngestPublisherOptions {
  /** Event name. Default: the topic. */
  name?: (message: OutboxMessage) => string;
  /** Event data. Default: the payload. */
  data?: (message: OutboxMessage) => unknown;
}

/**
 * Publish as Inngest events through `@bunavel/inngest`'s client (loaded at boot, only when
 * used). The event `id` is the message id: Inngest ignores a second event with the same id
 * for 24 hours, so a redelivery doesn't trigger functions twice. `ts` is the message's
 * creation time. Events registered with schemas are validated as `inngest.send()` does.
 */
export function inngestPublisher(options: InngestPublisherOptions = {}): OutboxPublisherFactory {
  const { name, data } = options;

  return {
    kind: 'inngest',
    async create(resolve) {
      const { Inngest } = await loadInngest();
      const client = resolve(Inngest);

      if (!client) throw new Error('inngestPublisher: InngestModule is not registered');

      return {
        async publish(message) {
          await client.send({
            id: message.id,
            name: name ? name(message) : message.topic,
            data: data ? data(message) : message.payload,
            ts: message.createdAt.getTime(),
          });
        },
      };
    },
  };
}
