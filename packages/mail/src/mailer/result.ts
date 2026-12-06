import type { SendResult } from '../interfaces/send-result.interface';
import type { MailTransport, TransportResult } from '../interfaces/transport.interface';

export function result(
  t: MailTransport,
  r: TransportResult,
  idempotencyKey: string,
  attempts: number,
): SendResult {
  return {
    id: r.id,
    transport: t.name,
    idempotencyKey,
    attempts,
    ...(r.response === undefined ? {} : { response: r.response }),
  };
}
