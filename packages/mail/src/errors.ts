import type { SendResult } from './transport';

/** Base class of every error `@bunavel/mail` throws. */
export class MailError extends Error {
  override name = 'MailError';
}

/**
 * The message can't be sent as given: no recipients, no body, a header injection attempt,
 * an attachment too large to queue... Nothing was sent. Never retried.
 */
export class MailValidationError extends MailError {
  override name = 'MailValidationError';
  constructor(readonly issues: readonly string[]) {
    super(`Invalid mail message: ${issues.join('; ')}`);
  }
}

/**
 * Whether the provider may have accepted the message despite the failure:
 * - `'not_sent'`: it definitely did not (a 4xx rejection, 429, 503, connection refused).
 * - `'unknown'`: it might have (a timeout, a dropped connection, a 500 after the request
 *   was received). Sending it elsewhere could deliver it twice.
 */
export type MailDelivery = 'not_sent' | 'unknown';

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

/** One transport failed one attempt. Transports throw these; the Mailer adds the rest. */
export class MailTransportError extends MailError {
  override name = 'MailTransportError';
  readonly status: number | undefined;
  readonly code: string | undefined;
  readonly providerMessage: string | undefined;
  readonly retryable: boolean;
  readonly delivery: MailDelivery;
  readonly retryAfter: number | undefined;
  readonly response: unknown;

  constructor(
    readonly transport: string,
    message: string,
    options: MailTransportErrorOptions = {},
  ) {
    super(`${transport}: ${message}`, options.cause === undefined ? {} : { cause: options.cause });
    this.status = options.status;
    this.code = options.code;
    this.providerMessage = options.providerMessage;
    this.retryable = options.retryable ?? false;
    this.delivery = options.delivery ?? 'not_sent';
    this.retryAfter = options.retryAfter;
    this.response = options.response;
  }
}

/**
 * Every transport (and every retry) failed. `transport`, `status`, `code` and
 * `providerMessage` are those of the last failure; `failures` holds each attempt's error,
 * in order.
 */
export class MailSendError extends MailError {
  override name = 'MailSendError';
  readonly transport: string;
  readonly status: number | undefined;
  readonly code: string | undefined;
  readonly providerMessage: string | undefined;
  /** `'unknown'` if any attempt may have been accepted. */
  readonly delivery: MailDelivery;

  /**
   * False when an attempt may have been delivered by a transport with no idempotency key
   * (and `retryUnknown` is off): sending the same message again could deliver it twice.
   * The queue's processor doesn't retry such a job.
   */
  readonly retrySafe: boolean;

  constructor(
    readonly failures: readonly MailTransportError[],
    options: { retrySafe?: boolean } = {},
  ) {
    const last = failures.at(-1)!;
    const tries = failures.length === 1 ? '' : ` (${failures.length} attempts)`;
    super(`Mail not sent${tries}: ${last.message}`, { cause: last });
    this.transport = last.transport;
    this.status = last.status;
    this.code = last.code;
    this.providerMessage = last.providerMessage;
    this.delivery = failures.some((f) => f.delivery === 'unknown') ? 'unknown' : 'not_sent';
    this.retrySafe = options.retrySafe ?? true;
  }

  /** True when no attempt was retryable, so trying again later won't help. */
  get permanent(): boolean {
    return this.failures.every((f) => !f.retryable);
  }
}

/** `sendBatch()` sent some messages but not all. `results` is in input order. */
export class MailBatchError extends MailError {
  override name = 'MailBatchError';
  constructor(readonly results: ReadonlyArray<SendResult | MailError>) {
    const failed = results.filter((r) => r instanceof MailError);
    super(
      `${failed.length} of ${results.length} messages not sent: ${(failed[0] as MailError).message}`,
      { cause: failed[0] },
    );
  }

  /** The messages that failed, with their index in the batch. */
  get failed(): Array<{ index: number; error: MailError }> {
    const out: Array<{ index: number; error: MailError }> = [];
    this.results.forEach((r, index) => {
      if (r instanceof MailError) out.push({ index, error: r });
    });
    return out;
  }
}
