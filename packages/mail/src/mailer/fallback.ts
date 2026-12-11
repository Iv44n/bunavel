import { MailSendError } from '../errors/mail-send.error';
import type { MailTransportError } from '../errors/mail-transport.error';
import type { Resolved } from './resolve-mailer-options';

/** A MailSendError, saying whether sending again could deliver twice. */
export function sendError(
  config: Resolved,
  failures: readonly MailTransportError[],
): MailSendError {
  const byName = new Map(config.transports.map((t) => [t.name, t]));
  const retrySafe =
    config.retryUnknown ||
    failures.every((f) => f.delivery === 'not_sent' || byName.get(f.transport)?.idempotent);

  return new MailSendError(failures, { retrySafe });
}

/** Fall back only if no attempt so far may have reached a provider, unless told to. */
export function canFallback(config: Resolved, failures: readonly MailTransportError[]): boolean {
  return config.fallbackOnUnknown || failures.every((f) => f.delivery === 'not_sent');
}
