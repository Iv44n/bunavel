import { trimChar } from '@bunavel/core/internal';
import { formatAddress } from '../address/format-address';
import { MailTransportError } from '../errors/mail-transport.error';
import type { Address } from '../interfaces/address.interface';
import type { PreparedMessage } from '../interfaces/prepared-message.interface';
import type { MailTransport, TransportResult } from '../interfaces/transport.interface';
import { USER_AGENT } from '../mail.constants';
import { httpError } from '../utils/http-error';
import { providerOptions } from '../utils/provider-options';
import { readBody } from '../utils/read-body';
import { toBase64 } from '../utils/to-base64';

export interface PostmarkOptions {
  /** A Server API token (the server's API Tokens tab). */
  serverToken: string;
  /** Default `'outbound'` (Postmark's default transactional stream). */
  messageStream?: string;
  /** Transport name, for errors and `message.provider`. Default `'postmark'`. */
  name?: string;
  /** Default `'https://api.postmarkapp.com'`. */
  baseUrl?: string;
  /** Default: the global `fetch`. */
  fetch?: typeof fetch;
}

// https://postmarkapp.com/developer/api/email-api
const MAX_RECIPIENTS = 50; // To, Cc and Bcc together
const MAX_BYTES = 10 * 1024 * 1024; // 413 above this on /email

interface PostmarkResponse {
  ErrorCode?: unknown;
  Message?: unknown;
  MessageID?: unknown;
}

/**
 * Postmark over `fetch` (`POST /email`, `POST /email/batch`). Postmark documents no
 * idempotency key, so a failure with an unknown outcome (a timeout, a 500) is not retried
 * unless the Mailer has `retryUnknown: true`, which can deliver a message twice.
 */
export function postmark(options: PostmarkOptions): MailTransport {
  if (typeof options?.serverToken !== 'string' || options.serverToken === '')
    throw new Error('postmark(): serverToken is required');

  const name = options.name ?? 'postmark';
  const baseUrl = trimChar(options.baseUrl ?? 'https://api.postmarkapp.com', '/', 'end');
  const doFetch = options.fetch ?? fetch;
  const list = (a: readonly Address[]) => a.map(formatAddress).join(', ');

  const payload = (m: PreparedMessage): Record<string, unknown> => {
    const body: Record<string, unknown> = {
      From: formatAddress(m.from),
      To: list(m.to),
      Subject: m.subject,
    };

    if (m.cc.length) body.Cc = list(m.cc);

    if (m.bcc.length) body.Bcc = list(m.bcc);

    if (m.replyTo.length) body.ReplyTo = list(m.replyTo);

    if (m.html !== undefined) body.HtmlBody = m.html;

    if (m.text !== undefined) body.TextBody = m.text;

    const headers = Object.entries(m.headers);

    if (headers.length) body.Headers = headers.map(([Name, Value]) => ({ Name, Value }));

    if (m.attachments.length)
      body.Attachments = m.attachments.map((a) => ({
        Name: a.filename,
        Content: toBase64(a.content),
        ContentType: a.contentType,
        ...(a.contentId === undefined
          ? {}
          : { ContentID: a.contentId.startsWith('cid:') ? a.contentId : `cid:${a.contentId}` }),
      }));

    if (Object.keys(m.tags).length) body.Metadata = m.tags;

    if (options.messageStream) body.MessageStream = options.messageStream;

    return { ...body, ...providerOptions(m, name) };
  };

  /** A 200 can still carry a refusal (always, per message, on /email/batch). */
  const refusal = (r: PostmarkResponse | undefined, res: Response): MailTransportError => {
    const code = r?.ErrorCode === undefined ? undefined : String(r.ErrorCode);
    const providerMessage = typeof r?.Message === 'string' ? r.Message : undefined;

    return new MailTransportError(
      name,
      `ErrorCode ${code}${providerMessage ? `: ${providerMessage}` : ''}`,
      { status: res.status, code, providerMessage, retryable: false, response: r },
    );
  };

  const post = async (path: string, body: unknown, signal: AbortSignal) => {
    const res = await doFetch(`${baseUrl}${path}`, {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
        'user-agent': USER_AGENT,
        'x-postmark-server-token': options.serverToken,
      },
      body: JSON.stringify(body),
      signal,
    });
    const data = await readBody(res);

    if (!res.ok) {
      // { ErrorCode, Message }; the code is also in X-PM-ApiErrorCode.
      const err = (data ?? {}) as PostmarkResponse;
      const code =
        err.ErrorCode !== undefined
          ? String(err.ErrorCode)
          : (res.headers.get('x-pm-apierrorcode') ?? undefined);

      throw httpError(name, res, data, {
        code,
        providerMessage: typeof err.Message === 'string' ? err.Message : undefined,
      });
    }

    return { res, data };
  };

  return {
    name,
    // No idempotency key: a retry after an unknown outcome could deliver twice.
    idempotent: false,
    batchLimit: 500,
    validate(m) {
      const issues: string[] = [];

      if (m.to.length + m.cc.length + m.bcc.length > MAX_RECIPIENTS)
        issues.push(`${name}: at most ${MAX_RECIPIENTS} recipients (to, cc and bcc together)`);

      const size = m.attachments.reduce((n, a) => n + Math.ceil(a.content.byteLength / 3) * 4, 0);

      if (size > MAX_BYTES) issues.push(`${name}: a message is limited to 10 MB`);

      return issues;
    },
    async send(message, ctx): Promise<TransportResult> {
      const { res, data } = await post('/email', payload(message), ctx.signal);
      const r = data as PostmarkResponse | undefined;

      if (r?.ErrorCode !== undefined && r.ErrorCode !== 0) throw refusal(r, res);

      return { id: typeof r?.MessageID === 'string' ? r.MessageID : undefined, response: data };
    },
    async sendBatch(messages, ctx) {
      const { res, data } = await post('/email/batch', messages.map(payload), ctx.signal);

      if (!Array.isArray(data) || data.length !== messages.length)
        throw new MailTransportError(name, 'unexpected /email/batch response', {
          status: res.status,
          delivery: 'unknown',
          response: data,
        });

      return (data as PostmarkResponse[]).map((r) =>
        r.ErrorCode !== undefined && r.ErrorCode !== 0
          ? refusal(r, res)
          : { id: typeof r.MessageID === 'string' ? r.MessageID : undefined, response: r },
      );
    },
  };
}
