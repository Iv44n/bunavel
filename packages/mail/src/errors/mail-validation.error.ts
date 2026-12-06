import { MailError } from './mail.error';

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
