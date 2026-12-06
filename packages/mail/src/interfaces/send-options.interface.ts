import type { AttemptTracker } from './attempt-tracker.interface';

export interface SendOptions {
  /** Cancels the send, retries and fallback included; it rejects with the signal's reason. */
  signal?: AbortSignal;
  /** Overrides the Mailer's per-attempt `timeout`. */
  timeout?: number;
  /**
   * Sent as the provider's idempotency key where supported (Resend), so retrying the same
   * logical send (e.g. from your own job) is not delivered twice. Default: a random UUID per
   * send, kept across its retries.
   */
  idempotencyKey?: string;
}

export interface InternalSendOptions extends SendOptions {
  track?: AttemptTracker;
}
