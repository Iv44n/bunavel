import { channel, type Channel } from 'node:diagnostics_channel';
import { inject, ModuleRef, type Token } from '@bunavel/core';
import type { WebhookEvent } from '../interfaces/events.interface';
import { CHANNEL_PREFIX, EVENT_PREFIX, WEBHOOKS_OPTIONS } from '../webhooks.constants';

interface EventEmitterLike {
  emit(event: string, payload?: unknown): boolean;
}

const channels = new Map<string, Channel>();

const channelFor = (type: string): Channel => {
  let c = channels.get(type);

  if (!c) channels.set(type, (c = channel(`${CHANNEL_PREFIX}${type}`)));

  return c;
};

/**
 * Where webhook events go: `onEvent`, `on()` listeners, `node:diagnostics_channel`
 * (`bunavel:webhooks:<type>`), `@bunavel/events` as `webhooks.<type>` when EventsModule is
 * registered, and the logger. A throwing subscriber is logged, never allowed to fail the
 * delivery or request that reported it.
 */
export class WebhooksEvents {
  private readonly options = inject(WEBHOOKS_OPTIONS);
  private readonly moduleRef = inject(ModuleRef);
  private readonly listeners = new Set<(event: WebhookEvent) => void>();
  private emitter: EventEmitterLike | undefined;

  async onModuleInit(): Promise<void> {
    try {
      // @ts-ignore optional peer, may not be installed
      const mod = (await import('@bunavel/events')) as { EventEmitter: Token<EventEmitterLike> };

      for (const m of this.moduleRef.container.modules)
        if (m.records.has(mod.EventEmitter)) {
          this.emitter = m.get(mod.EventEmitter, { optional: true });
          break;
        }
    } catch {
      // @bunavel/events isn't installed: no forwarding.
    }
  }

  /** Subscribe; returns an unsubscribe function. */
  on(listener: (event: WebhookEvent) => void): () => void {
    this.listeners.add(listener);

    return () => this.listeners.delete(listener);
  }

  emit(event: WebhookEvent): void {
    this.log(event);
    const failed = (error: unknown) =>
      this.options.logger.error(`a webhooks ${event.type} subscriber threw`, error);

    const call = (fn: (event: WebhookEvent) => unknown) => {
      try {
        const result = fn(event);

        // An async subscriber's rejection is logged, never left unhandled.
        if (typeof (result as PromiseLike<unknown> | undefined)?.then === 'function')
          (result as PromiseLike<unknown>).then(undefined, failed);
      } catch (error) {
        failed(error);
      }
    };

    if (this.options.onEvent) call(this.options.onEvent);

    for (const listener of this.listeners) call(listener);

    const c = channelFor(event.type);

    if (c.hasSubscribers) call((e) => c.publish(e));

    const emitter = this.emitter;

    if (emitter) call((e) => emitter.emit(`${EVENT_PREFIX}${e.type}`, e));
  }

  private log(event: WebhookEvent): void {
    const { logger } = this.options;

    switch (event.type) {
      case 'delivered':
        logger.debug(
          `delivered ${event.delivery.type} ${event.delivery.messageId} to ${event.delivery.endpointId} (${event.statusCode}, ${event.durationMs}ms)`,
        );
        break;
      case 'retry-scheduled':
        logger.debug(
          `delivery ${event.delivery.id} attempt ${event.attempt} failed (${event.error}); retrying in ${event.delayMs}ms`,
        );
        break;
      case 'delivery-failed':
        logger.warn(
          `delivery ${event.delivery.id} of ${event.delivery.type} to ${event.delivery.endpointId} failed for good (${event.reason}): ${event.error}`,
        );
        break;
      case 'endpoint-disabled':
        logger.warn(`endpoint ${event.endpointId} of ${event.tenant} disabled (${event.reason})`);
        break;
      case 'destination-blocked':
        logger.warn(
          `endpoint ${event.endpointId} of ${event.tenant} blocked: ${event.reason}${event.address ? ` (${event.address})` : ''}`,
        );
        break;
      case 'verification-failed':
        logger.warn(
          `incoming webhook for "${event.receiver}" refused (${event.reason}): ${event.detail}`,
        );
        break;
    }
  }
}
