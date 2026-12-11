import type { WebhooksEvents } from '../events/webhooks-events';
import type { EndpointRow, WebhookStore } from '../interfaces/store.interface';
import type { EndpointDisabledReason } from '../webhooks.types';

/**
 * Disable an endpoint and fail its pending deliveries (`endpoint-disabled`). Emits
 * `endpoint-disabled` once, from whoever disabled it first. With `failingSince`, the disable
 * only lands while the stored failure clock still has that value (compare and swap), so an
 * endpoint that recovered meanwhile (a success cleared the clock) stays enabled.
 */
export async function disableEndpoint(
  store: WebhookStore,
  events: WebhooksEvents,
  row: EndpointRow,
  reason: EndpointDisabledReason,
  now: number,
  failingSince?: number,
): Promise<void> {
  const patch = {
    enabled: false,
    disabledReason: reason,
    disabledAt: now,
    pausedUntil: null,
    updatedAt: now,
  };

  if (failingSince !== undefined) {
    if (!(await store.updateEndpointIf(row.id, { failingSince, enabled: true }, patch))) return;
  } else {
    const current = await store.getEndpoint(row.id);

    if (!current || !current.enabled) return;

    await store.updateEndpoint(row.id, patch);
  }

  await store.failPending(row.id, 'endpoint-disabled', now);
  events.emit({ type: 'endpoint-disabled', endpointId: row.id, tenant: row.tenant, reason });
}

/** Subscribed to `type`: listed, or `'*'`. */
export const subscribes = (row: EndpointRow, type: string): boolean =>
  row.eventTypes.includes('*') || row.eventTypes.includes(type);
