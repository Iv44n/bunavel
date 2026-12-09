import type { WebhookDeliveryStatus, WebhookFailureReason } from '../webhooks.types';

/** One delivery: a message to one endpoint. */
export interface WebhookDelivery {
  readonly id: string;
  /** The message id, sent as `webhook-id` on every attempt and replay. */
  readonly messageId: string;
  readonly endpointId: string;
  readonly tenant: string;
  readonly type: string;
  readonly status: WebhookDeliveryStatus;
  /** Attempts in the current round (a replay starts a new round). */
  readonly attempts: number;
  readonly nextAttemptAt: Date | undefined;
  readonly lastStatusCode: number | undefined;
  readonly lastError: string | undefined;
  readonly failureReason: WebhookFailureReason | undefined;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly completedAt: Date | undefined;
}

/** One HTTP attempt of a delivery. */
export interface WebhookDeliveryAttempt {
  /** 1-based, across rounds. */
  readonly n: number;
  readonly startedAt: Date;
  readonly durationMs: number;
  readonly statusCode: number | undefined;
  readonly ok: boolean;
  readonly error: string | undefined;
  /** The start of the response body (at most `delivery.maxResponseSize` bytes). */
  readonly response: string | undefined;
}

/** `WebhookDeliveries.get()`: the delivery, its attempts and the exact body sent. */
export interface WebhookDeliveryDetail extends WebhookDelivery {
  readonly body: string;
  readonly attemptLog: readonly WebhookDeliveryAttempt[];
}

export interface DeliveryFilter {
  endpointId?: string;
  status?: WebhookDeliveryStatus;
  type?: string;
  /** Created at or after. */
  since?: Date | number;
}

export interface DeliveryListOptions extends DeliveryFilter {
  limit?: number;
  after?: string;
}

/** Backlog numbers. */
export interface WebhookDeliveryStats {
  pending: number;
  /** Pending and due now. */
  due: number;
  /** Being sent (leased by a worker). */
  leased: number;
  succeeded: number;
  failed: number;
  /** How long the oldest due delivery has waited past its time, in ms (0 when none). */
  lagMs: number;
}

/** What one worker round did. */
export interface WebhookWorkerRunResult {
  claimed: number;
  delivered: number;
  retried: number;
  failed: number;
  /** Handed back unsent (paused endpoint, shutdown). */
  released: number;
  /** Results that couldn't be recorded: another worker took the delivery over. */
  leaseLost: number;
}
