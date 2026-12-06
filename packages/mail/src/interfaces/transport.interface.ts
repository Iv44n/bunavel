import type { MailTransportError } from '../errors/mail-transport.error';
import type { PreparedMessage } from './prepared-message.interface';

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
