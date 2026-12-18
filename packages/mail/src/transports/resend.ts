import { trimChar } from '@bunavel/core/internal';
import { formatAddress } from '../address/format-address';
import { MailTransportError } from '../errors/mail-transport.error';
import type { PreparedMessage } from '../interfaces/prepared-message.interface';
import type {
  MailTransport,
  TransportContext,
  TransportResult,
} from '../interfaces/transport.interface';
import { USER_AGENT } from '../mail.constants';
import { httpError } from '../utils/http-error';
import { providerOptions } from '../utils/provider-options';
import { readBody } from '../utils/read-body';
import { toBase64 } from '../utils/to-base64';

export interface ResendOptions {
  /** A Resend API key (`re_...`). */
  apiKey: string;
  /** Transport name, for errors and `message.provider`. Default `'resend'`. */
  name?: string;
  /** Default `'https://api.resend.com'`. */
  baseUrl?: string;
  /** Default: the global `fetch`. */
  fetch?: typeof fetch;
}

// https://resend.com/docs/api-reference/emails/send-email
const MAX_TO = 50;
const MAX_ATTACHMENTS_BYTES = 40 * 1024 * 1024; // after base64
const TAG = /^[A-Za-z0-9_-]{1,256}$/;
// 429s that waiting a few seconds won't fix (https://resend.com/docs/api-reference/errors).
const QUOTA = new Set(['daily_quota_exceeded', 'monthly_quota_exceeded']);
// 409s that are worth retrying: another request with the same idempotency key is in flight.
const RETRYABLE_409 = new Set(['concurrent_idempotent_requests', 'resource_locked']);
// 409s that mean this key was (or is being) used: the message is probably on its way, so
// sending it elsewhere could deliver it twice.
const UNKNOWN_409 = new Set(['concurrent_idempotent_requests', 'invalid_idempotent_request']);

/**
 * Resend over `fetch` (`POST /emails`, `POST /emails/batch`), with the message's
 * idempotency key as `Idempotency-Key`, so a retried request is not sent twice.
 */
export function resend(options: ResendOptions): MailTransport {
  if (typeof options?.apiKey !== 'string' || options.apiKey === '')
    throw new Error('resend(): apiKey is required');

  const name = options.name ?? 'resend';
  const baseUrl = trimChar(options.baseUrl ?? 'https://api.resend.com', '/', 'end');
  const doFetch = options.fetch ?? fetch;

  const payload = (m: PreparedMessage): Record<string, unknown> => {
    const body: Record<string, unknown> = {
      from: formatAddress(m.from),
      to: m.to.map(formatAddress),
      subject: m.subject,
    };

    if (m.cc.length) body.cc = m.cc.map(formatAddress);

    if (m.bcc.length) body.bcc = m.bcc.map(formatAddress);

    if (m.replyTo.length) body.reply_to = m.replyTo.map(formatAddress);

    if (m.html !== undefined) body.html = m.html;

    if (m.text !== undefined) body.text = m.text;

    if (Object.keys(m.headers).length) body.headers = m.headers;

    if (m.attachments.length)
      body.attachments = m.attachments.map((a) => ({
        filename: a.filename,
        content: toBase64(a.content),
        content_type: a.contentType,
        ...(a.contentId === undefined ? {} : { content_id: a.contentId }),
      }));

    const tags = Object.entries(m.tags);

    if (tags.length) body.tags = tags.map(([tag, value]) => ({ name: tag, value }));

    return { ...body, ...providerOptions(m, name) };
  };

  const post = async (path: string, body: unknown, ctx: TransportContext) => {
    const res = await doFetch(`${baseUrl}${path}`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${options.apiKey}`,
        'content-type': 'application/json',
        // Resend rejects requests without a User-Agent (403).
        'user-agent': USER_AGENT,
        'idempotency-key': ctx.idempotencyKey,
      },
      body: JSON.stringify(body),
      signal: ctx.signal,
    });
    const data = await readBody(res);

    if (!res.ok) throw toError(res, data);

    return data;
  };

  const toError = (res: Response, data: unknown): MailTransportError => {
    // Error bodies look like { statusCode, name, message }.
    const err = (data ?? {}) as { name?: unknown; message?: unknown };
    const code = typeof err.name === 'string' ? err.name : undefined;
    const providerMessage = typeof err.message === 'string' ? err.message : undefined;
    let retryable: boolean | undefined;
    let delivery: 'unknown' | undefined;

    if (res.status === 429 && code && QUOTA.has(code)) retryable = false;

    if (res.status === 409) {
      retryable = code !== undefined && RETRYABLE_409.has(code);

      if (code !== undefined && UNKNOWN_409.has(code)) delivery = 'unknown';
    }

    return httpError(name, res, data, { code, providerMessage, retryable, delivery });
  };

  return {
    name,
    // Resend deduplicates by Idempotency-Key for 24 hours
    // (https://resend.com/docs/dashboard/emails/idempotency-keys).
    idempotent: true,
    idempotencyWindow: 24 * 60 * 60 * 1000,
    batchLimit: 100,
    validate(m) {
      const issues: string[] = [];

      if (m.to.length > MAX_TO) issues.push(`${name}: at most ${MAX_TO} \`to\` recipients`);

      for (const [tag, value] of Object.entries(m.tags))
        if (!TAG.test(tag) || !TAG.test(value))
          issues.push(
            `${name}: tag ${JSON.stringify(tag)}: names and values may only contain ASCII letters, digits, _ and - (max 256)`,
          );

      const size = m.attachments.reduce((n, a) => n + Math.ceil(a.content.byteLength / 3) * 4, 0);

      if (size > MAX_ATTACHMENTS_BYTES)
        issues.push(`${name}: attachments exceed 40 MB (after base64 encoding)`);

      return issues;
    },
    // "The attachments field isn't supported yet" on /emails/batch, nor scheduling.
    supportsBatch: (m) =>
      m.attachments.length === 0 && providerOptions(m, name).scheduled_at === undefined,
    async send(message, ctx): Promise<TransportResult> {
      const data = (await post('/emails', payload(message), ctx)) as { id?: unknown } | undefined;

      return { id: typeof data?.id === 'string' ? data.id : undefined, response: data };
    },
    async sendBatch(messages, ctx) {
      const data = (await post('/emails/batch', messages.map(payload), ctx)) as
        { data?: Array<{ id?: unknown }> } | undefined;
      const ids = data?.data ?? [];

      return messages.map((_, i) => {
        const id = ids[i]?.id;

        return { id: typeof id === 'string' ? id : undefined, response: ids[i] };
      });
    },
  };
}
