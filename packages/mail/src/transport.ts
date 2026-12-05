import { MailTransportError, type MailDelivery } from './errors';
import type { PreparedMessage } from './message';

/** What a transport gets with each call. */
export interface TransportContext {
  /** Aborts on the send's timeout or the caller's signal: pass it to `fetch()`. */
  readonly signal: AbortSignal;
  /**
   * Stable across retries of one message (and across the jobs retries of a queued one):
   * send it as the provider's idempotency key where there is one.
   */
  readonly idempotencyKey: string;
  /** 1 for the first attempt on this transport, 2 for the first retry... */
  readonly attempt: number;
}

/** What the provider said when it accepted a message. */
export interface TransportResult {
  /** The provider's message id. */
  readonly id?: string;
  /** The parsed response, for debugging. */
  readonly response?: unknown;
}

/**
 * A way to deliver mail. Implement it to add a provider: `send()` either resolves with the
 * provider's id or throws a `MailTransportError` saying whether it is worth retrying and
 * whether the message might have been accepted anyway (`delivery`). Anything else it throws
 * is treated as a network failure (retryable, delivery unknown). The Mailer validates and
 * renders messages, and handles retries, timeouts and fallback.
 */
export interface MailTransport {
  /** Unique within a Mailer; names errors and selects `message.provider[name]`. */
  readonly name: string;
  /**
   * Whether the provider deduplicates by `context.idempotencyKey`, so sending again after a
   * failure that may have been delivered (`delivery: 'unknown'`) can't deliver twice. Without
   * it (the default), such failures are not retried unless `retryUnknown` is set.
   */
  readonly idempotent?: boolean;
  /**
   * How long the provider remembers an idempotency key, in ms (Resend: 24 hours). A queued
   * message whose earlier attempt may have been delivered is not retried after this.
   */
  readonly idempotencyWindow?: number;
  send(message: PreparedMessage, context: TransportContext): Promise<TransportResult>;
  /**
   * Send several messages in one request. Resolve with one entry per message, in order: a
   * result, or the `MailTransportError` of a message the provider refused on its own (the
   * others were sent). Throw when the whole request failed.
   */
  sendBatch?(
    messages: readonly PreparedMessage[],
    context: TransportContext,
  ): Promise<Array<TransportResult | MailTransportError>>;
  /** Most messages per `sendBatch()` call. Default: all of them. */
  readonly batchLimit?: number;
  /** Whether `sendBatch()` can carry this message (e.g. no attachments); others go one by one. */
  supportsBatch?(message: PreparedMessage): boolean;
  /** Problems the provider would reject this message for, checked before anything is sent. */
  validate?(message: PreparedMessage): string[];
  /** Called on app shutdown. */
  close?(): void | Promise<void>;
}

/** The outcome of one sent message. */
export interface SendResult {
  /** The provider's message id, if it returned one. */
  readonly id: string | undefined;
  /** Name of the transport that sent it (not the first one if it fell back). */
  readonly transport: string;
  readonly idempotencyKey: string;
  /** Attempts made in all, across transports. */
  readonly attempts: number;
  readonly response?: unknown;
}

// ---- helpers for HTTP transports ----

/**
 * Milliseconds to wait from a `Retry-After` header (delta-seconds or an HTTP date), or
 * undefined when absent or unparsable.
 */
export function parseRetryAfter(value: string | null, now = Date.now()): number | undefined {
  if (value === null) return undefined;
  const trimmed = value.trim();
  if (/^\d+(\.\d+)?$/.test(trimmed)) return Math.round(Number(trimmed) * 1000);
  const at = Date.parse(trimmed);
  return Number.isNaN(at) ? undefined : Math.max(0, at - now);
}

/** Reads a response body as JSON, or as `{ text }` when it isn't JSON. */
export async function readBody(res: Response): Promise<unknown> {
  const text = await res.text();
  if (text === '') return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return { text: text.length > 1000 ? `${text.slice(0, 1000)}...` : text };
  }
}

/** Base64 of bytes, for JSON APIs. */
export function toBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
}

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

/** A provider-specific option bag from `message.provider[name]`, or `{}`. */
export function providerOptions(message: PreparedMessage, name: string): Record<string, unknown> {
  return message.provider[name] ?? {};
}

export const USER_AGENT = 'bunavel-mail/0.0.1';
