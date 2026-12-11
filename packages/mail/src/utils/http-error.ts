import { MailTransportError } from '../errors/mail-transport.error';
import type { MailDelivery } from '../mail.types';
import { parseRetryAfter } from './parse-retry-after';

/**
 * Classifies an HTTP failure the way most mail APIs need: 408, 409, 425, 429 and 5xx are
 * retryable; a 5xx other than 503 may have been accepted (`delivery: 'unknown'`).
 */
export function httpError(
  transport: string,
  res: Response,
  body: unknown,
  details: {
    code?: string;
    providerMessage?: string;
    retryable?: boolean;
    delivery?: MailDelivery;
  } = {},
): MailTransportError {
  const status = res.status;
  const retryable = details.retryable ?? ([408, 409, 425, 429].includes(status) || status >= 500);
  const delivery = details.delivery ?? (status >= 500 && status !== 503 ? 'unknown' : 'not_sent');
  const what = details.providerMessage ?? res.statusText;

  return new MailTransportError(
    transport,
    `HTTP ${status}${details.code ? ` ${details.code}` : ''}${what ? `: ${what}` : ''}`,
    {
      status,
      code: details.code,
      providerMessage: details.providerMessage,
      retryable,
      delivery,
      retryAfter: parseRetryAfter(res.headers.get('retry-after')),
      response: body,
    },
  );
}
