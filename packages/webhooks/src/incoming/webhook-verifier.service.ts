import { inject } from '@bunavel/core';
import {
  OutboxInbox,
  OutboxStore,
  type InboxResult,
  type OutboxTransactionLike,
} from '@bunavel/outbox';
import { WebhooksConfigError, WebhookVerificationError } from '../errors';
import { WebhooksEvents } from '../events/webhooks-events';
import type { IncomingWebhook, IncomingWebhookRequest } from '../interfaces/receiver.interface';
import { fromUtf8, sha256Hex } from '../utils/bytes';
import { MAX_INBOX_ID, WEBHOOKS_OPTIONS } from '../webhooks.constants';
import { HeldClaim, InboxClaims } from './inbox-claims';
import { readRawBody } from './raw-body';
import type { ResolvedReceiver } from './resolve-receivers';

/** @internal A verified webhook plus what the interceptor needs after the handler. */
export interface VerifiedWebhook<P = unknown> extends IncomingWebhook<P> {
  readonly dedupe: boolean;
  /** Recorded in the inbox already (by processInTransaction, or an earlier delivery). */
  seen(): Promise<boolean>;
  /**
   * Claim the id before the handler runs, and check it wasn't processed, in one step:
   * `claimed` (run the handler), `busy` (another delivery of it is in flight) or `done`.
   */
  claim(): Promise<'claimed' | 'busy' | 'done'>;
  /** The handler failed: drop the claim, record nothing (the sender's retry runs it again). */
  release(): Promise<void>;
  /** The handler succeeded: record it (unless processInTransaction did) and drop the claim. */
  markProcessed(): Promise<void>;
}

/**
 * Verifies incoming webhooks against the receivers in the module options:
 * `inject(WebhookVerifier)`. `@VerifyWebhook(name)` uses it on routes; call `verify()` or
 * `verifyRequest()` yourself anywhere else (a raw `Bun.serve` handler, a queue job).
 */
export class WebhookVerifier {
  private readonly options = inject(WEBHOOKS_OPTIONS);
  private readonly inbox = inject(OutboxInbox, { optional: true });
  private readonly outboxStore = inject(OutboxStore, { optional: true });
  private readonly claims =
    this.inbox && this.outboxStore ? new InboxClaims(this.inbox, this.outboxStore) : undefined;
  private readonly events = inject(WebhooksEvents);

  onModuleInit(): void {
    const needsInbox = [...this.options.receivers.values()].filter((r) => r.dedupe);

    if (needsInbox.length > 0 && !this.inbox)
      throw new WebhooksConfigError(
        `WebhooksModule: receivers ${needsInbox.map((r) => `"${r.name}"`).join(', ')} deduplicate through the outbox inbox table (the database OutboxModule uses, not the webhook store): ` +
          'register OutboxModule from @bunavel/outbox, or set dedupe: false',
      );
  }

  private receiver(name: string): ResolvedReceiver {
    const r = this.options.receivers.get(name);

    if (!r)
      throw new WebhooksConfigError(
        `no webhook receiver named "${name}" in WebhooksModule receivers`,
      );

    return r;
  }

  /** Read the raw body of `req` (a clone) and verify it. */
  async verifyRequest<P = unknown>(name: string, req: Request): Promise<VerifiedWebhook<P>> {
    const receiver = this.receiver(name);
    let body: Uint8Array;

    try {
      body = await readRawBody(req, receiver.maxBodySize);
    } catch (error) {
      if (error instanceof WebhookVerificationError) this.report(name, error);

      throw error;
    }

    return this.verify<P>(name, { headers: req.headers, body });
  }

  /**
   * Check the signature, the replay window and the payload; resolve the webhook. Throws
   * WebhookVerificationError (reason in `reason`, also emitted as `verification-failed`).
   */
  async verify<P = unknown>(
    name: string,
    request: IncomingWebhookRequest,
  ): Promise<VerifiedWebhook<P>> {
    const receiver = this.receiver(name);

    try {
      const verified = await receiver.scheme.verify(request, receiver.keys, {
        tolerance: receiver.tolerance,
        now: Date.now(),
        header: receiver.header,
      });
      let payload: P;

      try {
        payload = JSON.parse(fromUtf8(request.body)) as P;
      } catch {
        throw new WebhookVerificationError('invalid-payload', 'the body is not JSON');
      }

      const raw =
        receiver.id?.(payload, request) ??
        verified.id ??
        receiver.scheme.idFromPayload?.(payload, request);

      if (receiver.dedupe && (typeof raw !== 'string' || raw === ''))
        throw new WebhookVerificationError(
          'missing-id',
          'no id to deduplicate by (set the receiver id option)',
        );

      const id = typeof raw === 'string' ? inboxId(raw) : '';

      return this.webhook(receiver, request, id, verified.timestamp, payload);
    } catch (error) {
      if (error instanceof WebhookVerificationError) this.report(name, error);

      throw error;
    }
  }

  private report(receiver: string, error: WebhookVerificationError): void {
    this.events.emit({
      type: 'verification-failed',
      receiver,
      reason: error.reason,
      detail: error.message,
    });
  }

  private webhook<P>(
    receiver: ResolvedReceiver,
    request: IncomingWebhookRequest,
    id: string,
    timestamp: Date | undefined,
    payload: P,
  ): VerifiedWebhook<P> {
    const inbox = this.inbox;
    const claims = this.claims;
    const active = receiver.dedupe && id !== '';
    const warn = (m: string, e?: unknown) => this.options.logger.warn(m, e);
    let recorded = false;
    let held: HeldClaim | undefined;

    const needInbox = (): OutboxInbox => {
      if (!inbox)
        throw new WebhooksConfigError(
          'processInTransaction needs OutboxModule from @bunavel/outbox',
        );

      return inbox;
    };

    return {
      receiver: receiver.name,
      id,
      timestamp,
      payload,
      rawBody: request.body,
      headers: request.headers,
      dedupe: receiver.dedupe,
      async processInTransaction<T, X extends OutboxTransactionLike>(
        tx: X,
        work: (tx: X) => T | Promise<T>,
      ): Promise<InboxResult<T>> {
        if (id === '')
          throw new WebhooksConfigError(`receiver "${receiver.name}" gave no id to record`);

        const result = await needInbox().processInTransaction(tx, receiver.consumer, id, work);

        recorded = true;

        return result;
      },
      async seen(): Promise<boolean> {
        return active && (await needInbox().has(receiver.consumer, id));
      },
      async claim(): Promise<'claimed' | 'busy' | 'done'> {
        if (!active || !claims) return 'claimed';

        const { consumer, claimTimeout } = receiver;
        const found = await claims.claim(consumer, id, claimTimeout);

        if (found.state === 'claimed')
          held = new HeldClaim(
            claims,
            consumer,
            id,
            found.token,
            claimTimeout,
            receiver.maxProcessing,
            warn,
          );

        return found.state;
      },
      async release(): Promise<void> {
        await held?.release();
      },
      async markProcessed(): Promise<void> {
        if (!active) return;

        try {
          if (!recorded) await needInbox().record(receiver.consumer, id);

          recorded = true;
        } finally {
          await held?.release();
        }
      },
    };
  }
}

/** Ids longer than the inbox column are hashed to 64 hex characters. */
export const inboxId = (id: string): string => (id.length > MAX_INBOX_ID ? sha256Hex(id) : id);
