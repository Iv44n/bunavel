/** Milliseconds, or a string such as `'500ms'`, `'30s'`, `'5m'`, `'1h'`, `'2d'`. */
export type Duration = number | `${number}${'ms' | 's' | 'm' | 'h' | 'd'}`;

/** A delivery's state: waiting (or being sent), delivered, or given up on. */
export type WebhookDeliveryStatus = 'pending' | 'succeeded' | 'failed';

/**
 * Why a delivery failed for good: every attempt failed (`exhausted`), the receiver or
 * `retryIf` refused it (`rejected`, e.g. a 410), its endpoint was disabled or deleted, or the
 * destination resolved to an address the SSRF policy blocks.
 */
export type WebhookFailureReason =
  | 'exhausted'
  | 'rejected'
  | 'endpoint-disabled'
  | 'endpoint-deleted'
  | 'destination-blocked';

/** Why an endpoint was disabled: failing for `disableEndpointAfter`, a 410 Gone, or by hand. */
export type EndpointDisabledReason = 'failing' | 'gone' | 'manual';

/** Why an incoming webhook was refused. Only events and logs carry it, never the response. */
export type VerificationFailureReason =
  | 'missing-header'
  | 'invalid-header'
  | 'invalid-signature'
  | 'timestamp-out-of-tolerance'
  | 'invalid-payload'
  | 'missing-id'
  | 'body-too-large';
