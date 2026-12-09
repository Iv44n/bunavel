import type { VerificationFailureReason } from './webhooks.types';

/**
 * Base class of every error this package throws. `status` is the HTTP status it maps to when
 * it reaches a response (map it with an exception filter or ErrorMappers), when it has one.
 */
export class WebhooksError extends Error {
  override name = 'WebhooksError';
  readonly status: number | undefined = undefined;
}

/** An endpoint URL or subscription was refused (scheme, credentials, blocked host, unknown type). */
export class InvalidWebhookEndpointError extends WebhooksError {
  override name = 'InvalidWebhookEndpointError';
  override readonly status = 400;
}

/** No endpoint with that id for the tenant (another tenant's endpoint counts as missing). */
export class WebhookEndpointNotFoundError extends WebhooksError {
  override name = 'WebhookEndpointNotFoundError';
  override readonly status = 404;
  constructor(readonly endpointId: string) {
    super(`webhook endpoint ${endpointId} not found`);
  }
}

/** No delivery with that id for the tenant. */
export class WebhookDeliveryNotFoundError extends WebhooksError {
  override name = 'WebhookDeliveryNotFoundError';
  override readonly status = 404;
  constructor(readonly deliveryId: string) {
    super(`webhook delivery ${deliveryId} not found`);
  }
}

/** `dispatch()` got a type outside `eventTypes`, a bad tenant, or data that isn't JSON. */
export class InvalidWebhookMessageError extends WebhooksError {
  override name = 'InvalidWebhookMessageError';
  override readonly status = 400;
}

/**
 * An incoming webhook failed verification. `reason` is for logs and events only: the HTTP
 * response says no more than "verification failed".
 */
export class WebhookVerificationError extends WebhooksError {
  override name = 'WebhookVerificationError';
  override readonly status: number;
  constructor(
    readonly reason: VerificationFailureReason,
    detail?: string,
  ) {
    super(detail ?? `webhook verification failed: ${reason}`);
    this.status = reason === 'invalid-payload' ? 400 : reason === 'body-too-large' ? 413 : 401;
  }
}

/** The destination resolved to (or is) an address the SSRF policy blocks. Not retried. */
export class WebhookDestinationBlockedError extends WebhooksError {
  override name = 'WebhookDestinationBlockedError';
  constructor(
    readonly reason: string,
    readonly address: string | undefined,
  ) {
    super(`webhook destination blocked: ${reason}${address ? ` (${address})` : ''}`);
  }
}

/** An attempt timed out (`delivery.timeout`). Retried. */
export class WebhookDeliveryTimeoutError extends WebhooksError {
  override name = 'WebhookDeliveryTimeoutError';
  constructor(readonly timeoutMs: number) {
    super(`webhook delivery timed out after ${timeoutMs}ms`);
  }
}

/** Thrown by a custom transport to fail a delivery at once, without retrying. */
export class NonRetryableWebhookError extends WebhooksError {
  override name = 'NonRetryableWebhookError';
}

/** The webhook tables are missing or behind and `migrate` is off, or migrating failed. */
export class WebhookSchemaError extends WebhooksError {
  override name = 'WebhookSchemaError';
}

/** The module is misconfigured (thrown at boot). */
export class WebhooksConfigError extends WebhooksError {
  override name = 'WebhooksConfigError';
}

/**
 * A message id was dispatched again with a different tenant, type or body. A message id is
 * used once: it is the `webhook-id` receivers deduplicate by, so reusing it (after outbox
 * retention forgot the first) would be dropped by receivers or, across tenants, send one
 * tenant's body under another tenant's signature. The fan-out refuses it instead, and the
 * outbox dead-letters the message.
 */
export class WebhookMessageConflictError extends WebhooksError {
  override name = 'WebhookMessageConflictError';
  constructor(readonly messageId: string) {
    super(
      `webhook message ${messageId} was already dispatched with a different tenant, type or body; message ids can't be reused`,
    );
  }
}

/** Throws WebhookMessageConflictError unless `stored` is the same message as `next`. */
export function assertSameMessage(
  stored: { tenant: string; type: string; body: string } | undefined,
  next: { id: string; tenant: string; type: string; body: string },
): void {
  if (
    stored &&
    (stored.tenant !== next.tenant || stored.type !== next.type || stored.body !== next.body)
  )
    throw new WebhookMessageConflictError(next.id);
}
