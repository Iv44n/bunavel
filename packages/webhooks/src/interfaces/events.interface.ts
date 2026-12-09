import type {
  EndpointDisabledReason,
  VerificationFailureReason,
  WebhookFailureReason,
} from '../webhooks.types';
import type { WebhookDelivery } from './delivery.interface';

export interface WebhookDeliveredEvent {
  type: 'delivered';
  delivery: WebhookDelivery;
  statusCode: number;
  attempt: number;
  durationMs: number;
}

export interface WebhookRetryScheduledEvent {
  type: 'retry-scheduled';
  delivery: WebhookDelivery;
  error: string;
  statusCode: number | undefined;
  attempt: number;
  delayMs: number;
}

export interface WebhookDeliveryFailedEvent {
  type: 'delivery-failed';
  delivery: WebhookDelivery;
  error: string;
  statusCode: number | undefined;
  attempt: number;
  reason: WebhookFailureReason;
}

export interface WebhookEndpointDisabledEvent {
  type: 'endpoint-disabled';
  endpointId: string;
  tenant: string;
  reason: EndpointDisabledReason;
}

export interface WebhookDestinationBlockedEvent {
  type: 'destination-blocked';
  endpointId: string;
  tenant: string;
  reason: string;
  address: string | undefined;
}

export interface WebhookVerificationFailedEvent {
  type: 'verification-failed';
  receiver: string;
  reason: VerificationFailureReason;
  detail: string;
}

/**
 * What the package reports: to `onEvent`, `WebhooksEvents.on()` listeners, the
 * `node:diagnostics_channel` channel `bunavel:webhooks:<type>`, and `@bunavel/events` as
 * `webhooks.<type>` when EventsModule is registered.
 */
export type WebhookEvent =
  | WebhookDeliveredEvent
  | WebhookRetryScheduledEvent
  | WebhookDeliveryFailedEvent
  | WebhookEndpointDisabledEvent
  | WebhookDestinationBlockedEvent
  | WebhookVerificationFailedEvent;

export type WebhookEventType = WebhookEvent['type'];
