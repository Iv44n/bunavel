import { inject } from '@bunavel/core';
import { WebhookDeliveryNotFoundError } from '../errors';
import type {
  DeliveryFilter,
  DeliveryListOptions,
  WebhookDelivery,
  WebhookDeliveryDetail,
  WebhookDeliveryStats,
} from '../interfaces/delivery.interface';
import type { WebhookScope } from '../interfaces/endpoint.interface';
import type { DeliveryQuery } from '../interfaces/store.interface';
import { WebhooksStorage } from '../stores/webhooks-storage';
import type { Duration } from '../webhooks.types';
import { toAttempt, toDelivery } from '../utils/mappers';
import { toMs } from '../utils/to-ms';
import { pageSize, tenantOf } from './webhook-endpoints.service';
import { WebhookWorker } from './webhook-worker';

const STATUSES = new Set(['pending', 'succeeded', 'failed']);
const FILTER_KEYS = new Set(['endpointId', 'status', 'type', 'since']);

function query(tenant: string | undefined, filter: DeliveryFilter = {}): DeliveryQuery {
  if (filter.status !== undefined && !STATUSES.has(filter.status))
    throw new TypeError(
      `status must be pending, succeeded or failed, got ${String(filter.status)}`,
    );

  const since = filter.since instanceof Date ? filter.since.getTime() : filter.since;

  if (since !== undefined && !Number.isFinite(since))
    throw new TypeError('since must be a Date or epoch ms');

  return { tenant, endpointId: filter.endpointId, status: filter.status, type: filter.type, since };
}

/**
 * The delivery log: `inject(WebhookDeliveries)`. `list`, `get` and `retry` need a scope with
 * a tenant, like `WebhookEndpoints`; only `stats()` called without a scope and `prune()`
 * span every tenant.
 */
export class WebhookDeliveries {
  private readonly store = inject(WebhooksStorage).store;
  private readonly worker = inject(WebhookWorker);

  /** Newest first, paged by `after` (the last id of the previous page). */
  async list(scope: WebhookScope, options: DeliveryListOptions = {}): Promise<WebhookDelivery[]> {
    const rows = await this.store.listDeliveries({
      ...query(tenantOf(scope), options),
      limit: pageSize(options.limit),
      after: options.after,
    });

    return rows.map(toDelivery);
  }

  /** The delivery, every attempt (status, duration, response excerpt, error) and the body sent. */
  async get(scope: WebhookScope, id: string): Promise<WebhookDeliveryDetail> {
    const row = await this.store.getDelivery(id, tenantOf(scope));

    if (!row) throw new WebhookDeliveryNotFoundError(id);

    const [message, attempts] = await Promise.all([
      this.store.getMessage(row.messageId),
      this.store.listAttempts(id),
    ]);

    return Object.freeze({
      ...toDelivery(row),
      body: message?.body ?? '',
      attemptLog: Object.freeze(attempts.map(toAttempt)),
    });
  }

  /**
   * Send again: one delivery by id, or every delivery matching a filter (e.g. all failed
   * ones of an endpoint since an outage began). Each starts a new round now, with the same
   * `webhook-id` and body. Deliveries being sent this moment are left alone. Resolves how
   * many were requeued.
   */
  async retry(scope: WebhookScope, idOrFilter: string | DeliveryFilter): Promise<number> {
    const tenant = tenantOf(scope);
    let q: DeliveryQuery;

    if (typeof idOrFilter === 'string') q = { tenant, ids: [idOrFilter] };
    else {
      const unknown = Object.keys(idOrFilter ?? {}).filter((k) => !FILTER_KEYS.has(k));

      if (unknown.length > 0)
        throw new TypeError(
          `WebhookDeliveries.retry: unknown filter keys ${unknown.join(', ')} (use endpointId, status, type, since)`,
        );

      q = query(tenant, idOrFilter);

      // Checked on what will be queried, so nothing outside the filter can widen it.
      if ([q.endpointId, q.status, q.type, q.since].every((v) => v === undefined))
        throw new TypeError(
          'WebhookDeliveries.retry: pass an id or a filter (endpointId, status, type, since); an empty one would resend everything',
        );
    }

    if (typeof idOrFilter === 'string' && !(await this.store.getDelivery(idOrFilter, tenant)))
      throw new WebhookDeliveryNotFoundError(idOrFilter);

    const n = await this.store.retryDeliveries(q, Date.now());

    if (n > 0) this.worker.notify();

    return n;
  }

  /**
   * Backlog numbers for one tenant, or across every tenant when called with no scope at all
   * (an operator's view; a scope with a missing tenant is refused, never widened).
   */
  async stats(scope?: WebhookScope): Promise<WebhookDeliveryStats> {
    return this.store.stats(scope === undefined ? undefined : tenantOf(scope), Date.now());
  }

  /**
   * Delete finished deliveries (and their attempts and messages) completed more than
   * `olderThan` ago, across every tenant (a maintenance job, not a tenant action). Pending
   * ones are never pruned. Resolves how many deliveries went.
   */
  async prune(olderThan: Duration, batch = 1000): Promise<number> {
    if (!Number.isSafeInteger(batch) || batch < 1)
      throw new RangeError(
        `WebhookDeliveries.prune: batch must be a positive integer, got ${String(batch)}`,
      );

    const before = Date.now() - toMs(olderThan, 'WebhookDeliveries.prune olderThan', true);
    let total = 0;

    for (;;) {
      const n = await this.store.prune(before, batch);

      total += n;

      if (n < batch) return total;
    }
  }
}
