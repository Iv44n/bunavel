import { NonRetryableMessageError, OutboxNoHandlerError } from '../errors';
import type { BoundHandler, OutboxHandlerContext } from '../interfaces/outbox-handler.interface';
import type { OutboxMessage } from '../interfaces/outbox-message.interface';
import type {
  OutboxPublishContext,
  OutboxPublisher,
} from '../interfaces/outbox-publisher.interface';
import type { OutboxExplorer } from '../outbox.explorer';
import type { OutboxInbox } from '../outbox-inbox.service';

/**
 * The built-in `local` publisher: runs the `@OnOutboxMessage` handlers of the topic in this
 * process, concurrently. With its inbox (default), a handler that already handled the
 * message id is skipped, so a retry after another handler failed runs only the ones left.
 */
export class LocalPublisher implements OutboxPublisher {
  constructor(
    private readonly explorer: OutboxExplorer,
    private readonly inbox: OutboxInbox,
  ) {}

  async publish(message: OutboxMessage, { signal }: OutboxPublishContext): Promise<void> {
    const handlers = this.explorer.handlers(message.topic);

    if (handlers.length === 0)
      throw new OutboxNoHandlerError(message.topic, 'no @OnOutboxMessage handler in this process');

    const settled = await Promise.allSettled(handlers.map((h) => this.run(h, message, signal)));
    const errors = settled.flatMap((s) => (s.status === 'rejected' ? [s.reason as unknown] : []));

    if (errors.length === 0) return;

    // One handler refusing the message for good dead-letters it; else it's retried.
    throw errors.find((e) => e instanceof NonRetryableMessageError) ?? errors[0];
  }

  private async run(h: BoundHandler, message: OutboxMessage, signal: AbortSignal): Promise<void> {
    if (h.inbox && (await this.inbox.has(h.consumer, message.id))) return;

    let recorded = false;
    const context: OutboxHandlerContext = {
      message,
      consumer: h.consumer,
      attempt: message.attempt,
      signal,
      processInTransaction: async (tx, work) => {
        const result = await this.inbox.processInTransaction(tx, h.consumer, message.id, work);

        recorded = true;

        return result;
      },
    };

    await h.run(message.payload, context);

    if (h.inbox && !recorded) await this.inbox.record(h.consumer, message.id);
  }
}
