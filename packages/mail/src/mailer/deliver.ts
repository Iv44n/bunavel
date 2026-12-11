import type { MailTransportError } from '../errors/mail-transport.error';
import type { PreparedMessage } from '../interfaces/prepared-message.interface';
import type { SendOptions } from '../interfaces/send-options.interface';
import type { SendResult } from '../interfaces/send-result.interface';
import { canFallback, sendError } from './fallback';
import type { Resolved } from './resolve-mailer-options';
import { result } from './result';
import { attempts } from './retry';

export async function deliver(
  config: Resolved,
  prepared: PreparedMessage,
  idempotencyKey: string,
  options: SendOptions,
  from = 0,
  prior: readonly MailTransportError[] = [],
): Promise<SendResult> {
  const { transports } = config;
  const failures: MailTransportError[] = [...prior];

  for (let ti = from; ti < transports.length; ti++) {
    const t = transports[ti]!;
    const out = await attempts(
      config,
      t,
      (ctx) => t.send(prepared, ctx),
      idempotencyKey,
      options,
      failures,
    );

    if (out) return result(t, out.value, idempotencyKey, failures.length + 1);

    if (!canFallback(config, failures)) break;
  }

  throw sendError(config, failures);
}
