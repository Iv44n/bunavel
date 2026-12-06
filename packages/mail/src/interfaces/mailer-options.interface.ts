import type { AddressInput } from '../mail.types';
import type { RenderOptions } from './render-options.interface';
import type { MailTransport } from './transport.interface';

export interface RetryOptions {
  /** Retries per transport after the first attempt. Default 2. */
  retries?: number;
  /** First backoff delay in ms; it doubles per retry, with jitter. Default 250. */
  minDelay?: number;
  /** Longest backoff delay in ms. Default 5000. */
  maxDelay?: number;
  /**
   * Longest `Retry-After` to wait for, in ms. A provider asking for longer is not retried
   * (the next transport is tried instead). Default 30_000.
   */
  maxRetryAfter?: number;
}

export interface MailerOptions {
  /** Default sender for messages without `from`. */
  from?: AddressInput;
  /** One transport... */
  transport?: MailTransport;
  /** ...or several: each is tried in turn when the previous one fails (see `fallbackOnUnknown`). */
  transports?: readonly MailTransport[];
  /** Retries on the same transport for retryable failures (429, 5xx, network, timeout). */
  retries?: number | RetryOptions;
  /** Max ms per attempt, through an AbortSignal; 0 for none. Default 30_000. */
  timeout?: number;
  /**
   * Fall back to the next transport even after a failure that may have been delivered (a
   * timeout, a dropped connection, a 500): the message can then arrive twice. Default false:
   * only failures where the provider surely did not accept the message fall back.
   */
  fallbackOnUnknown?: boolean;
  /**
   * Retry a failure that may have been delivered (`delivery: 'unknown'`: a timeout, a dropped
   * connection, a 500) even on a transport without idempotency keys (Postmark, most custom
   * ones), on the spot and as a queued job: a message may then arrive twice. Default false:
   * such a message may be lost instead, and the error says so. Transports with idempotency
   * keys (Resend) retry these failures anyway, since the provider deduplicates.
   */
  retryUnknown?: boolean;
  /** How React templates are rendered. */
  render?: RenderOptions;
}
