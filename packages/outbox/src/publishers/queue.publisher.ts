import type { OutboxMessage } from '../interfaces/outbox-message.interface';
import type { OutboxPublisherFactory } from '../interfaces/outbox-publisher.interface';
import { loadQueue } from '../utils/peers';

export interface QueuePublisherOptions {
  /** A QueueModule queue (`registerQueue`), or a function of the message naming one. */
  queue: string | ((message: OutboxMessage) => string);
  /** Job name. Default: the topic. */
  jobName?: (message: OutboxMessage) => string;
  /** Job data. Default: the payload. */
  data?: (message: OutboxMessage) => unknown;
  /** BullMQ job options (attempts, backoff, priority...). `jobId` is always the message id. */
  jobOptions?: Record<string, unknown> | ((message: OutboxMessage) => Record<string, unknown>);
}

/**
 * Publish as BullMQ jobs through `@bunavel/queue` (loaded at boot, only when used). The job
 * id is the message id, so a redelivery while the job still exists (until it's removed by
 * `removeOnComplete` / `removeOnFail`) adds nothing. Keep finished jobs at least as long as
 * a relay lease, or dedup in the processor with `OutboxInbox`.
 */
export function queuePublisher(options: QueuePublisherOptions): OutboxPublisherFactory {
  if (typeof options !== 'object' || options === null)
    throw new TypeError('queuePublisher: options { queue } are required');

  const { queue, jobName, data, jobOptions } = options;

  if (typeof queue !== 'function' && (typeof queue !== 'string' || queue === ''))
    throw new TypeError('queuePublisher: queue must be a queue name or a function');

  return {
    kind: 'queue',
    async create(resolve) {
      const { QueueRegistry } = await loadQueue();
      const registry = resolve(QueueRegistry);

      if (!registry) throw new Error('queuePublisher: QueueModule is not registered');

      const queueOf = (message: OutboxMessage) => {
        const name = typeof queue === 'function' ? queue(message) : queue;
        const found = registry.getQueue(name);

        if (!found)
          throw new Error(
            `queuePublisher: queue "${name}" is not registered (QueueModule.registerQueue)`,
          );

        return found;
      };

      // Looked up per message: QueueModule may still be creating its queues at this point
      // of boot. A missing queue fails the attempt (and is retried).
      return {
        async publish(message) {
          const extra = typeof jobOptions === 'function' ? jobOptions(message) : jobOptions;

          await queueOf(message).add(
            jobName ? jobName(message) : message.topic,
            data ? data(message) : message.payload,
            { ...extra, jobId: message.id },
          );
        },
      };
    },
  };
}
