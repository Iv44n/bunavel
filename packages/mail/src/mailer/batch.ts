import { MailBatchError } from '../errors/mail-batch.error';
import { MailError } from '../errors/mail.error';
import { MailSendError } from '../errors/mail-send.error';
import { MailTransportError } from '../errors/mail-transport.error';
import { MailValidationError } from '../errors/mail-validation.error';
import type { MailMessage } from '../interfaces/mail-message.interface';
import type { PreparedMessage } from '../interfaces/prepared-message.interface';
import type { SendOptions } from '../interfaces/send-options.interface';
import type { SendResult } from '../interfaces/send-result.interface';
import { pool } from '../utils/pool';
import { deliver } from './deliver';
import { canFallback, sendError } from './fallback';
import { idempotencyKeyOf } from './idempotency';
import type { Resolved } from './resolve-mailer-options';
import { result } from './result';
import { attempts } from './retry';

/** `Mailer.sendBatch()`: `prepare` is the Mailer's own `prepare()`. */
export async function sendBatch(
  config: Resolved,
  prepare: (message: MailMessage) => Promise<PreparedMessage>,
  messages: readonly MailMessage[],
  options: SendOptions = {},
): Promise<SendResult[]> {
  options.signal?.throwIfAborted();

  if (!Array.isArray(messages)) throw new TypeError('sendBatch(): expected an array of messages');

  if (messages.length === 0) return [];

  const key = idempotencyKeyOf(options);
  const issues: string[] = [];
  const prepared = await Promise.all(
    messages.map((m, i) =>
      prepare(m).catch((error: unknown) => {
        if (!(error instanceof MailValidationError)) throw error;

        issues.push(...error.issues.map((issue) => `messages[${i}]: ${issue}`));

        return undefined;
      }),
    ),
  );

  if (issues.length > 0) throw new MailValidationError(issues);

  const ready = prepared as PreparedMessage[];
  const results: Array<SendResult | MailError | undefined> = Array.from({ length: ready.length });
  const { transports } = config;
  // Failures on earlier transports, per message, so a final error lists every attempt.
  const prior = new Map<number, MailTransportError[]>();
  const failed = (i: number, failures: readonly MailTransportError[]) =>
    sendError(config, [...(prior.get(i) ?? []), ...failures]);

  let pending = ready.map((_, i) => i);

  for (let ti = 0; ti < transports.length && pending.length > 0; ti++) {
    const t = transports[ti]!;
    const last = ti === transports.length - 1;
    const batchable = t.sendBatch
      ? pending.filter((i) => t.supportsBatch?.(ready[i]!) ?? true)
      : [];
    const singles = pending.filter((i) => !batchable.includes(i));
    const next: number[] = [];
    // Refused inside a successful batch but surely not sent: retried alone on the next transport.
    const refused: number[] = [];

    const limit = Math.max(1, t.batchLimit ?? batchable.length);

    for (let start = 0; start < batchable.length; start += limit) {
      const chunk = batchable.slice(start, start + limit);
      const chunkKey = `${key}:${chunk[0]}-${chunk.at(-1)}`;
      const failures: MailTransportError[] = [];
      const out = await attempts(
        config,
        t,
        (ctx) =>
          t.sendBatch!(
            chunk.map((i) => ready[i]!),
            ctx,
          ),
        chunkKey,
        options,
        failures,
      );

      if (out === undefined) {
        for (const i of chunk) {
          if (!last && canFallback(config, failures)) {
            prior.set(i, [...(prior.get(i) ?? []), ...failures]);
            next.push(i);
          } else {
            results[i] = failed(i, failures);
          }
        }

        continue;
      }

      chunk.forEach((i, j) => {
        const r = out.value[j];

        if (r instanceof MailTransportError || r === undefined) {
          const refusal =
            r ??
            new MailTransportError(t.name, 'no result for this message in the batch', {
              delivery: 'unknown',
            });

          if (!last && canFallback(config, [...(prior.get(i) ?? []), refusal])) {
            prior.set(i, [...(prior.get(i) ?? []), refusal]);
            refused.push(i);
          } else {
            results[i] = failed(i, [refusal]);
          }
        } else {
          results[i] = result(t, r, chunkKey, (prior.get(i)?.length ?? 0) + failures.length + 1);
        }
      });
    }

    // One by one: from this transport on, or from the next one for batch refusals.
    const one = (i: number, from: number) => async () => {
      try {
        results[i] = await deliver(config, ready[i]!, `${key}:${i}`, options, from, prior.get(i));
      } catch (error) {
        if (!(error instanceof MailSendError)) throw error;

        results[i] = error;
      }
    };

    await pool(
      [...singles.map((i) => one(i, ti)), ...refused.map((i) => one(i, ti + 1))],
      5,
      (run) => run(),
    );
    pending = next;
  }

  const final = results as Array<SendResult | MailError>;

  if (final.some((r) => r instanceof MailError)) throw new MailBatchError(final);

  return final as SendResult[];
}
