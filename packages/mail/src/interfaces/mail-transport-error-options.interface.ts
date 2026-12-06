import type { MailDelivery } from '../mail.types';

export interface MailTransportErrorOptions {
  /** HTTP status, when the provider answered. */
  status?: number;
  /** The provider's error code or name (`rate_limit_exceeded`, Postmark's `ErrorCode`...). */
  code?: string;
  /** The provider's own error message. */
  providerMessage?: string;
  /** Worth trying again on the same transport (429, 5xx, network, timeout). Default false. */
  retryable?: boolean;
  /** Default `'not_sent'`. */
  delivery?: MailDelivery;
  /** Wait this many ms before retrying (from `Retry-After`). */
  retryAfter?: number;
  /** The parsed response body, for debugging. */
  response?: unknown;
  cause?: unknown;
}
