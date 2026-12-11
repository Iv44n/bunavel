import {
  NonRetryableWebhookError,
  WebhookDeliveryTimeoutError,
  WebhookDestinationBlockedError,
} from '../errors';
import type { WebhooksEvents } from '../events/webhooks-events';
import type { ResolvedWebhooksOptions } from '../interfaces/resolved-options.interface';
import type {
  DeliveryRow,
  DeliveryUpdate,
  EndpointRow,
  WebhookStore,
} from '../interfaces/store.interface';
import type { WebhookResponse, WebhookTransport } from '../interfaces/transport.interface';
import { standardHeaders } from '../signing/standard';
import { toDelivery } from '../utils/mappers';
import { parseRetryAfter } from '../utils/timers';
import type { WebhookFailureReason } from '../webhooks.types';
import { PAUSE_STATUSES, pauseFor, retryDelay } from './backoff';
import { disableEndpoint } from './endpoint-state';
import type { WebhookSecrets } from './webhook-secrets';

export type AttemptResult = 'delivered' | 'retried' | 'failed' | 'released' | 'leaseLost';

/**
 * Text safe to store in any database: no NUL (Postgres refuses it in text columns) and no
 * lone surrogates (invalid UTF-8). A response or error the receiver controls must never make
 * the result unrecordable.
 */
export const storable = (text: string): string => text.replaceAll('\u0000', '').toWellFormed();

/** At most `max` bytes of `text` (a custom transport may return more than it was asked). */
const excerpt = (text: string, max: number): string =>
  storable(
    Buffer.byteLength(text) <= max
      ? text
      : new TextDecoder().decode(Buffer.from(text).subarray(0, max)),
  );

const errorText = (error: unknown): string =>
  storable(
    (error instanceof Error ? `${error.name}: ${error.message}` : String(error)).slice(0, 1000),
  );

/** @internal One attempt of one leased delivery: sign, send, record, react. */
export class DeliveryAttempt {
  constructor(
    private readonly options: ResolvedWebhooksOptions,
    private readonly store: WebhookStore,
    private readonly secrets: WebhookSecrets,
    private readonly events: WebhooksEvents,
    private readonly transport: WebhookTransport,
  ) {}

  async run(row: DeliveryRow, token: string, abort: AbortSignal): Promise<AttemptResult> {
    const now = Date.now();

    // Claimed past its last attempt: earlier attempts ran but their results weren't recorded
    // (the lease expired, or the write failed). Stop rather than send forever.
    if (row.attempts > this.options.retry.attempts)
      return this.fail(
        row,
        token,
        'exhausted',
        'attempts used up; results went unrecorded',
        undefined,
        now,
      );

    const endpoint = await this.store.getEndpoint(row.endpointId);

    if (!endpoint)
      return this.fail(row, token, 'endpoint-deleted', 'the endpoint was deleted', undefined, now);

    if (!endpoint.enabled)
      return this.fail(row, token, 'endpoint-disabled', 'the endpoint is disabled', undefined, now);

    if (endpoint.pausedUntil !== null && endpoint.pausedUntil > now) {
      const n = await this.store.releaseDeliveries([row.id], token, now, endpoint.pausedUntil);

      return n > 0 ? 'released' : 'leaseLost';
    }

    const message = await this.store.getMessage(row.messageId);

    if (!message)
      return this.fail(row, token, 'rejected', 'the message was pruned', undefined, now);

    const started = Date.now();
    let response: WebhookResponse | undefined;
    let error: unknown;
    const timeout = AbortSignal.timeout(this.options.delivery.timeout);

    try {
      const keys = await this.secrets.signingKeys(endpoint, started);
      const headers = {
        'content-type': 'application/json',
        'user-agent': this.options.delivery.userAgent,
        ...standardHeaders(keys, message.id, Math.floor(started / 1000), message.body),
      };

      response = await this.transport.send(
        {
          url: endpoint.url,
          headers,
          body: message.body,
          deliveryId: row.id,
          messageId: message.id,
          endpointId: endpoint.id,
          tenant: row.tenant,
          type: row.type,
          attempt: row.attempts,
        },
        {
          signal: AbortSignal.any([timeout, abort]),
          maxResponseSize: this.options.delivery.maxResponseSize,
        },
      );
    } catch (e) {
      error =
        timeout.aborted && !abort.aborted
          ? new WebhookDeliveryTimeoutError(this.options.delivery.timeout)
          : e;
    }

    const finished = Date.now();

    // Shutdown aborted it mid-request: not the receiver's fault, so hand it back uncharged
    // and due now instead of counting a failed attempt (which could exhaust or disable).
    if (response === undefined && abort.aborted) {
      const n = await this.store.releaseDeliveries([row.id], token, finished);

      return n > 0 ? 'released' : 'leaseLost';
    }

    const durationMs = finished - started;
    const ok = response !== undefined && response.status >= 200 && response.status < 300;
    const n = (await this.store.listAttempts(row.id)).length + 1;
    const attempt = {
      deliveryId: row.id,
      n,
      startedAt: started,
      durationMs,
      statusCode: response?.status ?? null,
      ok,
      error: ok ? null : response ? `HTTP ${response.status}` : errorText(error),
      response: response ? excerpt(response.body, this.options.delivery.maxResponseSize) : null,
    };

    if (ok) {
      const update: DeliveryUpdate = {
        status: 'succeeded',
        nextAttemptAt: null,
        lastStatusCode: response!.status,
        lastError: null,
        failureReason: null,
        completedAt: finished,
      };

      if (!(await this.store.completeAttempt(row.id, token, update, attempt, finished)))
        return 'leaseLost';

      await this.markHealthy(endpoint.id, finished);
      this.events.emit({
        type: 'delivered',
        delivery: toDelivery({ ...row, ...update, updatedAt: finished }),
        statusCode: response!.status,
        attempt: row.attempts,
        durationMs,
      });

      return 'delivered';
    }

    const status = response?.status;
    const reason = attempt.error!;

    if (error instanceof WebhookDestinationBlockedError) {
      this.events.emit({
        type: 'destination-blocked',
        endpointId: endpoint.id,
        tenant: endpoint.tenant,
        reason: error.reason,
        address: error.address,
      });

      return this.fail(row, token, 'destination-blocked', reason, undefined, finished, attempt);
    }

    if (status === 410) {
      const result = await this.fail(row, token, 'rejected', reason, status, finished, attempt);

      await disableEndpoint(this.store, this.events, endpoint, 'gone', finished);

      return result;
    }

    const retryable =
      !(error instanceof NonRetryableWebhookError) && this.retryIf(response, error, row.attempts);

    if (!retryable) return this.fail(row, token, 'rejected', reason, status, finished, attempt);

    if (row.attempts >= this.options.retry.attempts) {
      const result = await this.fail(row, token, 'exhausted', reason, status, finished, attempt);

      await this.markFailing(endpoint, finished);

      return result;
    }

    const retryAfter = response
      ? parseRetryAfter(response.headers.get('retry-after'), finished)
      : undefined;
    const delayMs = retryDelay(this.options.retry, row.attempts, retryAfter);
    const update: DeliveryUpdate = {
      status: 'pending',
      nextAttemptAt: finished + delayMs,
      lastStatusCode: status ?? null,
      lastError: reason,
      failureReason: null,
      completedAt: null,
    };

    if (!(await this.store.completeAttempt(row.id, token, update, attempt, finished)))
      return 'leaseLost';

    if (status !== undefined && PAUSE_STATUSES.has(status)) {
      // Pause the endpoint for what it asked (Retry-After), else briefly; this delivery's own
      // backoff can be hours late in its schedule and mustn't hold the others. An existing
      // longer pause is kept.
      const until = finished + pauseFor(this.options.retry, row.attempts, retryAfter);
      const current = (await this.store.getEndpoint(endpoint.id))?.pausedUntil ?? 0;

      if (until > current)
        await this.store.updateEndpoint(endpoint.id, { pausedUntil: until, updatedAt: finished });
    }

    this.events.emit({
      type: 'retry-scheduled',
      delivery: toDelivery({ ...row, ...update, updatedAt: finished }),
      error: reason,
      statusCode: status,
      attempt: row.attempts,
      delayMs,
    });
    await this.markFailing(endpoint, finished);

    return 'retried';
  }

  /**
   * After a success: clear the failure clock, and a pause that has run out, by compare and
   * swap on the values read now (not the pre-send snapshot, which can miss a failure that
   * overlapped this request). A pause still running (a newer 429) is kept.
   */
  private async markHealthy(id: string, now: number): Promise<void> {
    for (let attempt = 0; attempt < 3; attempt++) {
      const fresh = await this.store.getEndpoint(id);

      if (!fresh) return;

      const clearPause = fresh.pausedUntil !== null && fresh.pausedUntil <= now;

      if (fresh.failingSince === null && !clearPause) return;

      const expected = { failingSince: fresh.failingSince, pausedUntil: fresh.pausedUntil };
      const patch = {
        failingSince: null,
        ...(clearPause ? { pausedUntil: null } : {}),
        updatedAt: now,
      };

      if (await this.store.updateEndpointIf(id, expected, patch)) return;
    }
  }

  /** `retry.retryIf`; one that throws is logged and the attempt retried like any failure. */
  private retryIf(response: WebhookResponse | undefined, error: unknown, attempt: number): boolean {
    try {
      return this.options.retry.retryIf?.(response, error, attempt) ?? true;
    } catch (thrown) {
      this.options.logger.error('retry.retryIf threw; retrying the delivery', thrown);

      return true;
    }
  }

  /**
   * Start (or continue) the endpoint's failure clock; disable it once it ran
   * `disableEndpointAfter`. Read fresh and written by compare and swap on the stored
   * `failing_since`, so a success that cleared the clock meanwhile wins.
   */
  private async markFailing(endpoint: EndpointRow, now: number): Promise<void> {
    const fresh = await this.store.getEndpoint(endpoint.id);

    if (!fresh || !fresh.enabled) return;

    if (fresh.failingSince === null) {
      await this.store.updateEndpointIf(endpoint.id, { failingSince: null }, { failingSince: now });

      return;
    }

    const limit = this.options.disableEndpointAfter;

    if (limit !== undefined && now - fresh.failingSince >= limit)
      await disableEndpoint(this.store, this.events, fresh, 'failing', now, fresh.failingSince);
  }

  private async fail(
    row: DeliveryRow,
    token: string,
    reason: WebhookFailureReason,
    error: string,
    statusCode: number | undefined,
    now: number,
    attempt?: Parameters<WebhookStore['completeAttempt']>[3],
  ): Promise<AttemptResult> {
    const update: DeliveryUpdate = {
      status: 'failed',
      nextAttemptAt: null,
      lastStatusCode: statusCode ?? null,
      lastError: error,
      failureReason: reason,
      completedAt: now,
    };

    if (!(await this.store.completeAttempt(row.id, token, update, attempt, now)))
      return 'leaseLost';

    this.events.emit({
      type: 'delivery-failed',
      delivery: toDelivery({ ...row, ...update, updatedAt: now }),
      error,
      statusCode,
      attempt: row.attempts,
      reason,
    });

    return 'failed';
  }
}
