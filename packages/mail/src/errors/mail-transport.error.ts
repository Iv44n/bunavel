import type { MailTransportErrorOptions } from '../interfaces/mail-transport-error-options.interface';
import type { MailDelivery } from '../mail.types';
import { MailError } from './mail.error';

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
