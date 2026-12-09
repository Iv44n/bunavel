import type { InboxResult, OutboxTransactionLike } from '@bunavel/outbox';
import type { WebhookSignatureScheme } from '../signing/scheme';
import type { Duration } from '../webhooks.types';

/** An incoming request as verification sees it: headers and the raw body bytes. */
export interface IncomingWebhookRequest {
  readonly headers: Headers;
  readonly body: Uint8Array;
}

/** What a scheme's `verify()` resolves once the signature matched. */
export interface SchemeVerification {
  /** The sender's message id, when the scheme carries one in signed data or a header. */
  id?: string;
  /** When the sender signed it, when the scheme says. */
  timestamp?: Date;
}

/** What `verify()` gets besides the request. */
export interface SchemeContext {
  /** The replay window in ms (`tolerance`). */
  readonly tolerance: number;
  /** Now, in epoch ms. */
  readonly now: number;
  /** The receiver's `header` option, if set. */
  readonly header: string | undefined;
}

export interface WebhookReceiverOptions {
  /** `'standard'`, `'stripe'`, `'github'`, or your own `WebhookSignatureScheme`. */
  scheme: 'standard' | 'stripe' | 'github' | WebhookSignatureScheme;
  /** The secret, or several during a rotation (any one matching passes). */
  secret: string | readonly string[];
  /** Replay window: a signed timestamp further from now than this fails. Default `'5m'`. */
  tolerance?: Duration;
  /** The signature header for `stripe` (default `stripe-signature`) or `github` (default `x-hub-signature-256`). */
  header?: string;
  /**
   * The id to deduplicate by, from the verified payload (GitHub signs no id: derive one from
   * the signed body, else the unsigned `x-github-delivery` header is used).
   */
  id?: (payload: unknown, request: IncomingWebhookRequest) => string | undefined;
  /** Skip ids already processed (the outbox inbox). Default true. */
  dedupe?: boolean;
  /** The inbox consumer name. Default `webhooks:<receiver name>`. */
  consumer?: string;
  /** Largest body read, in bytes. Default 1 MiB. */
  maxBodySize?: number;
  /**
   * How long an in-flight claim on an id holds before another delivery may take it over (a
   * process that crashed mid-handler leaves one). Default `'5m'`.
   */
  claimTimeout?: Duration;
  /**
   * The longest a handler keeps its claim by renewing it. Past this, renewal stops and the
   * claim expires `claimTimeout` later, so a hung handler can't keep its id answered 409
   * forever (the sender's retry then runs it again). Default `'5m'`.
   */
  maxProcessing?: Duration;
}

/** A verified incoming webhook: `incomingWebhook(ctx)` in a `@VerifyWebhook()` handler. */
export interface IncomingWebhook<P = unknown> {
  readonly receiver: string;
  /** The sender's id (hashed to 64 hex characters when longer than 64). */
  readonly id: string;
  readonly timestamp: Date | undefined;
  readonly payload: P;
  readonly rawBody: Uint8Array;
  readonly headers: Headers;
  /**
   * Record the id in the inbox inside `tx`, then run `work(tx)`: the record and your writes
   * commit together, so the webhook takes effect exactly once. `{ duplicate: true }` when it
   * had already committed.
   */
  processInTransaction<T, X extends OutboxTransactionLike>(
    tx: X,
    work: (tx: X) => T | Promise<T>,
  ): Promise<InboxResult<T>>;
}
