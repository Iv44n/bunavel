import { channel, type Channel } from 'node:diagnostics_channel';
import type { OutboxEvent } from '../interfaces/outbox-event.interface';
import type { OutboxLogger } from '../interfaces/outbox-logger.interface';
import { CHANNEL_PREFIX } from '../outbox.constants';

const channels = new Map<string, Channel>();

const channelFor = (type: string): Channel => {
  let c = channels.get(type);

  if (!c) channels.set(type, (c = channel(`${CHANNEL_PREFIX}${type}`)));

  return c;
};

/**
 * Where relay events go: the `onEvent` option, `relay.on()` listeners, and the
 * `node:diagnostics_channel` channel `bunavel:outbox:<type>`. A throwing subscriber is
 * logged, never allowed to fail the delivery that reported it.
 */
export class EventSink {
  private readonly listeners = new Set<(event: OutboxEvent) => void>();

  constructor(
    private readonly onEvent: ((event: OutboxEvent) => void) | undefined,
    private readonly logger: OutboxLogger,
  ) {}

  on(listener: (event: OutboxEvent) => void): () => void {
    this.listeners.add(listener);

    return () => this.listeners.delete(listener);
  }

  emit(event: OutboxEvent): void {
    const call = (fn: (event: OutboxEvent) => void) => {
      try {
        fn(event);
      } catch (error) {
        this.logger.error(`an outbox ${event.type} subscriber threw`, error);
      }
    };

    if (this.onEvent) call(this.onEvent);

    for (const listener of this.listeners) call(listener);

    const c = channelFor(event.type);

    if (c.hasSubscribers) call((e) => c.publish(e));
  }
}
