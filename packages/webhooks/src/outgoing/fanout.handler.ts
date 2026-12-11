import { inject, type Class } from '@bunavel/core';
import { NonRetryableMessageError, OnOutboxMessage } from '@bunavel/outbox';
import { WebhookMessageConflictError } from '../errors';
import { WebhooksStorage } from '../stores/webhooks-storage';
import { FANOUT_CONSUMER, WEBHOOKS_OPTIONS } from '../webhooks.constants';
import { subscribes } from './endpoint-state';
import type { DispatchPayload } from './webhooks.service';
import { WebhookWorker } from './webhook-worker';

/** @internal The fan-out, run by the outbox relay once a dispatching transaction commits. */
export abstract class WebhookFanout {
  private readonly options = inject(WEBHOOKS_OPTIONS);
  private readonly store = inject(WebhooksStorage).store;
  private readonly worker = inject(WebhookWorker);

  /**
   * One pending delivery per enabled endpoint of the tenant subscribed to the type, then a
   * wake-up for the worker. Idempotent (one delivery per message and endpoint), so the
   * relay's retries and redeliveries create nothing twice; no inbox needed.
   */
  async fanOut(payload: DispatchPayload): Promise<void> {
    const endpoints = (await this.store.enabledEndpoints(payload.tenant)).filter((e) =>
      subscribes(e, payload.type),
    );

    if (endpoints.length === 0) return;

    const now = Date.now();

    try {
      await this.store.createDeliveries(
        {
          id: payload.id,
          tenant: payload.tenant,
          type: payload.type,
          body: payload.body,
          createdAt: payload.createdAt,
        },
        endpoints.map((e) => e.id),
        now,
      );
    } catch (error) {
      // A reused message id: retrying can't help, so the outbox dead-letters it.
      if (error instanceof WebhookMessageConflictError) {
        this.options.logger.error(error.message, error);
        throw new NonRetryableMessageError(error.message, { cause: error });
      }

      throw error;
    }

    this.worker.notify();
  }
}

/** The fan-out provider for an outbox topic (decorators take the topic when the class is made). */
export function fanoutFor(topic: string): Class<WebhookFanout> {
  class Fanout extends WebhookFanout {
    @OnOutboxMessage<DispatchPayload>(topic, { consumer: FANOUT_CONSUMER, inbox: false })
    handle(payload: DispatchPayload): Promise<void> {
      return this.fanOut(payload);
    }
  }
  Object.defineProperty(Fanout, 'name', { value: 'WebhookFanout' });

  return Fanout;
}
