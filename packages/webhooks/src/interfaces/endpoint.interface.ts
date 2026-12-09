import type { Duration, EndpointDisabledReason } from '../webhooks.types';

/** Every endpoint call is scoped to a tenant: another tenant's endpoint is "not found". */
export interface WebhookScope {
  readonly tenant: string;
}

/** An endpoint as `WebhookEndpoints` returns it. Never carries the secret. */
export interface WebhookEndpoint {
  readonly id: string;
  readonly tenant: string;
  readonly url: string;
  readonly description: string | undefined;
  /** Subscribed message types; `'*'` subscribes to all of `eventTypes`. */
  readonly eventTypes: readonly string[];
  readonly enabled: boolean;
  readonly disabledReason: EndpointDisabledReason | undefined;
  readonly disabledAt: Date | undefined;
  /** Since when every attempt to it failed (undefined while healthy). */
  readonly failingSince: Date | undefined;
  /** Until when the old secret still signs, after `rotateSecret()`. */
  readonly previousSecretExpiresAt: Date | undefined;
  readonly metadata: Readonly<Record<string, string>>;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/** What `create()` resolves: the endpoint, and its secret (shown this once). */
export interface CreatedWebhookEndpoint {
  readonly endpoint: WebhookEndpoint;
  /** A Standard Webhooks `whsec_...` secret. */
  readonly secret: string;
}

export interface CreateWebhookEndpointInput {
  url: string;
  eventTypes: readonly string[];
  description?: string;
  metadata?: Record<string, string>;
  /** Bring your own `whsec_` secret (24 to 64 bytes), e.g. when moving from another sender. */
  secret?: string;
  /** Default true. */
  enabled?: boolean;
}

export interface UpdateWebhookEndpointInput {
  url?: string;
  eventTypes?: readonly string[];
  /** null clears it. */
  description?: string | null;
  metadata?: Record<string, string>;
  /** true re-enables a disabled endpoint (its failure clock restarts); false disables it. */
  enabled?: boolean;
}

export interface RotateSecretOptions {
  /** How long the old secret keeps signing. Default: `secretRotationOverlap`; 0 retires it now. */
  overlap?: Duration;
  /** The new `whsec_` secret. Default: a fresh one. */
  secret?: string;
}

export interface ListOptions {
  /** Page size, 1 to 500. Default 50. */
  limit?: number;
  /** The last id of the previous page (results are newest first). */
  after?: string;
}
