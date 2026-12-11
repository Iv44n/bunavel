import type { WebhookDelivery, WebhookDeliveryAttempt } from '../interfaces/delivery.interface';
import type { WebhookEndpoint } from '../interfaces/endpoint.interface';
import type { AttemptRow, DeliveryRow, EndpointRow } from '../interfaces/store.interface';
import type { EndpointDisabledReason, WebhookFailureReason } from '../webhooks.types';

const date = (ms: number | null): Date | undefined => (ms === null ? undefined : new Date(ms));

export function toEndpoint(row: EndpointRow, now: number): WebhookEndpoint {
  const overlap = row.previousSecret !== null && (row.previousSecretExpiresAt ?? 0) > now;

  return Object.freeze({
    id: row.id,
    tenant: row.tenant,
    url: row.url,
    description: row.description ?? undefined,
    eventTypes: Object.freeze([...row.eventTypes]),
    enabled: row.enabled,
    disabledReason: (row.disabledReason ?? undefined) as EndpointDisabledReason | undefined,
    disabledAt: date(row.disabledAt),
    failingSince: date(row.failingSince),
    previousSecretExpiresAt: overlap ? date(row.previousSecretExpiresAt) : undefined,
    metadata: Object.freeze({ ...row.metadata }),
    createdAt: new Date(row.createdAt),
    updatedAt: new Date(row.updatedAt),
  });
}

export function toDelivery(row: DeliveryRow): WebhookDelivery {
  return Object.freeze({
    id: row.id,
    messageId: row.messageId,
    endpointId: row.endpointId,
    tenant: row.tenant,
    type: row.type,
    status: row.status,
    attempts: row.attempts,
    nextAttemptAt: row.status === 'pending' ? date(row.nextAttemptAt) : undefined,
    lastStatusCode: row.lastStatusCode ?? undefined,
    lastError: row.lastError ?? undefined,
    failureReason: (row.failureReason ?? undefined) as WebhookFailureReason | undefined,
    createdAt: new Date(row.createdAt),
    updatedAt: new Date(row.updatedAt),
    completedAt: date(row.completedAt),
  });
}

export function toAttempt(row: AttemptRow): WebhookDeliveryAttempt {
  return Object.freeze({
    n: row.n,
    startedAt: new Date(row.startedAt),
    durationMs: row.durationMs,
    statusCode: row.statusCode ?? undefined,
    ok: row.ok,
    error: row.error ?? undefined,
    response: row.response ?? undefined,
  });
}
