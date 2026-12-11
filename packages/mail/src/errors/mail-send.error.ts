import type { MailDelivery } from '../mail.types';
import { MailError } from './mail.error';
import type { MailTransportError } from './mail-transport.error';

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
