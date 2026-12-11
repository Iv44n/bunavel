import { channel, type Channel } from 'node:diagnostics_channel';
import type { IdempotencyEvent, IdempotencyEventType } from '../interfaces/event.interface';

const channels = new Map<IdempotencyEventType, Channel>();

/** The `node:diagnostics_channel` channel of one event type: `bunavel:idempotency:<type>`. */
export function idempotencyChannel(type: IdempotencyEventType): Channel {
  let c = channels.get(type);

  if (!c) channels.set(type, (c = channel(`bunavel:idempotency:${type}`)));

  return c;
}

/**
 * Sends an event to `onEvent` and its diagnostics channel. Built only when someone listens.
 * A store failure with no listener is logged, since it means a response wasn't kept.
 */
export function emit(
  onEvent: ((event: IdempotencyEvent) => void) | undefined,
  type: IdempotencyEventType,
  build: () => Omit<IdempotencyEvent, 'type'>,
): void {
  const c = idempotencyChannel(type);

  if (!onEvent && !c.hasSubscribers) {
    if (
      type === 'store-failed' ||
      type === 'lost' ||
      type === 'renew-failed' ||
      type === 'abandoned'
    ) {
      const e = build();

      console.error(`[bunavel] idempotency: ${e.reason ?? 'store failed'}`, e.error);
    }

    return;
  }

  const event = { type, ...build() };

  if (c.hasSubscribers) c.publish(event);

  try {
    onEvent?.(event);
  } catch (error) {
    console.error('[bunavel] idempotency: onEvent threw', error);
  }
}
