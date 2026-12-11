import { assertSameMessage } from '../errors';
import { matches } from './memory-matches';
import type { WebhookDeliveryStats } from '../interfaces/delivery.interface';
import type {
  SecretPair,
  AttemptRow,
  DeliveryQuery,
  DeliveryRow,
  DeliveryUpdate,
  EndpointPatch,
  EndpointRow,
  MessageRow,
  WebhookStore,
} from '../interfaces/store.interface';

const copy = <T extends object>(row: T): T => structuredClone(row);
const newestFirst = (a: { id: string }, b: { id: string }) =>
  a.id < b.id ? 1 : a.id > b.id ? -1 : 0;

/**
 * Everything in this process's memory: for development and tests. Lost on restart and not
 * shared between instances, so production refuses it unless `allowInMemoryStorage`.
 */
export class MemoryWebhookStore implements WebhookStore {
  readonly inMemory = true;
  private readonly endpoints = new Map<string, EndpointRow>();
  private readonly messages = new Map<string, MessageRow>();
  private readonly deliveries = new Map<string, DeliveryRow>();
  private readonly attempts = new Map<string, AttemptRow[]>();

  async insertEndpoint(row: EndpointRow): Promise<void> {
    if (this.endpoints.has(row.id)) throw new Error(`endpoint ${row.id} exists`);

    this.endpoints.set(row.id, copy(row));
  }

  async getEndpoint(id: string, tenant?: string): Promise<EndpointRow | undefined> {
    const row = this.endpoints.get(id);

    return row && (tenant === undefined || row.tenant === tenant) ? copy(row) : undefined;
  }

  async listEndpoints(
    tenant: string | undefined,
    page: { limit: number; after?: string },
  ): Promise<EndpointRow[]> {
    return [...this.endpoints.values()]
      .filter(
        (e) =>
          (tenant === undefined || e.tenant === tenant) &&
          (page.after === undefined || e.id < page.after),
      )
      .sort(newestFirst)
      .slice(0, page.limit)
      .map(copy);
  }

  async updateEndpoint(id: string, patch: EndpointPatch): Promise<EndpointRow | undefined> {
    const row = this.endpoints.get(id);

    if (!row) return undefined;

    Object.assign(row, structuredClone(patch));

    return copy(row);
  }

  async swapSecrets(id: string, expected: SecretPair, next: SecretPair): Promise<boolean> {
    const row = this.endpoints.get(id);

    if (!row || row.secret !== expected.secret || row.previousSecret !== expected.previousSecret)
      return false;

    Object.assign(row, next);

    return true;
  }

  async updateEndpointIf(
    id: string,
    expected: { failingSince: number | null; enabled?: boolean; pausedUntil?: number | null },
    patch: EndpointPatch,
  ): Promise<boolean> {
    const row = this.endpoints.get(id);

    if (!row || row.failingSince !== expected.failingSince) return false;

    if (expected.enabled !== undefined && row.enabled !== expected.enabled) return false;

    if (expected.pausedUntil !== undefined && row.pausedUntil !== expected.pausedUntil)
      return false;

    Object.assign(row, structuredClone(patch));

    return true;
  }

  async deleteEndpoint(id: string, tenant: string): Promise<boolean> {
    const row = this.endpoints.get(id);

    if (!row || row.tenant !== tenant) return false;

    return this.endpoints.delete(id);
  }

  async enabledEndpoints(tenant: string): Promise<EndpointRow[]> {
    return [...this.endpoints.values()].filter((e) => e.tenant === tenant && e.enabled).map(copy);
  }

  async createDeliveries(
    message: MessageRow,
    endpointIds: readonly string[],
    now: number,
  ): Promise<number> {
    assertSameMessage(this.messages.get(message.id), message);

    if (!this.messages.has(message.id)) this.messages.set(message.id, copy(message));

    let created = 0;

    for (const endpointId of endpointIds) {
      const exists = [...this.deliveries.values()].some(
        (d) => d.messageId === message.id && d.endpointId === endpointId,
      );

      if (exists) continue;

      const id = `dlv_${Bun.randomUUIDv7().replaceAll('-', '')}`;

      this.deliveries.set(id, {
        id,
        messageId: message.id,
        endpointId,
        tenant: message.tenant,
        type: message.type,
        status: 'pending',
        attempts: 0,
        nextAttemptAt: now,
        lockedUntil: null,
        lockedBy: null,
        lastStatusCode: null,
        lastError: null,
        failureReason: null,
        createdAt: now,
        updatedAt: now,
        completedAt: null,
      });
      created++;
    }

    return created;
  }

  async getMessage(id: string): Promise<MessageRow | undefined> {
    const row = this.messages.get(id);

    return row && copy(row);
  }

  async claimDeliveries(
    batch: number,
    leaseMs: number,
    token: string,
    now: number,
  ): Promise<DeliveryRow[]> {
    const due = [...this.deliveries.values()]
      .filter(
        (d) =>
          d.status === 'pending' &&
          (d.nextAttemptAt ?? 0) <= now &&
          (d.lockedUntil === null || d.lockedUntil <= now),
      )
      .sort((a, b) => (a.nextAttemptAt ?? 0) - (b.nextAttemptAt ?? 0) || newestFirst(b, a))
      .slice(0, batch);

    for (const d of due) {
      d.lockedUntil = now + leaseMs;
      d.lockedBy = token;
      d.attempts += 1;
    }

    return due.map(copy);
  }

  async completeAttempt(
    id: string,
    token: string,
    update: DeliveryUpdate,
    attempt: AttemptRow | undefined,
    now: number,
  ): Promise<boolean> {
    const d = this.deliveries.get(id);

    if (!d || d.lockedBy !== token || d.status !== 'pending') return false;

    Object.assign(d, update, { lockedBy: null, lockedUntil: null, updatedAt: now });

    if (attempt) {
      const list = this.attempts.get(id) ?? [];

      list.push(copy(attempt));
      this.attempts.set(id, list);
    }

    return true;
  }

  async releaseDeliveries(
    ids: readonly string[],
    token: string,
    now: number,
    nextAttemptAt?: number,
    charge = false,
  ): Promise<number> {
    let n = 0;

    for (const id of ids) {
      const d = this.deliveries.get(id);

      if (!d || d.lockedBy !== token || d.status !== 'pending') continue;

      Object.assign(d, {
        lockedBy: null,
        lockedUntil: null,
        attempts: charge ? d.attempts : Math.max(0, d.attempts - 1),
        nextAttemptAt: nextAttemptAt ?? now,
        updatedAt: now,
      });
      n++;
    }

    return n;
  }

  async failPending(endpointId: string, reason: string, now: number): Promise<string[]> {
    const ids: string[] = [];

    for (const d of this.deliveries.values()) {
      if (d.endpointId !== endpointId || d.status !== 'pending') continue;

      Object.assign(d, {
        status: 'failed',
        failureReason: reason,
        nextAttemptAt: null,
        lockedBy: null,
        lockedUntil: null,
        completedAt: now,
        updatedAt: now,
      });
      ids.push(d.id);
    }

    return ids;
  }

  async listDeliveries(query: DeliveryQuery): Promise<DeliveryRow[]> {
    return [...this.deliveries.values()]
      .filter((d) => matches(d, query) && (query.after === undefined || d.id < query.after))
      .sort(newestFirst)
      .slice(0, query.limit ?? 50)
      .map(copy);
  }

  async getDelivery(id: string, tenant?: string): Promise<DeliveryRow | undefined> {
    const d = this.deliveries.get(id);

    return d && (tenant === undefined || d.tenant === tenant) ? copy(d) : undefined;
  }

  async listAttempts(deliveryId: string): Promise<AttemptRow[]> {
    return (this.attempts.get(deliveryId) ?? []).map(copy);
  }

  async retryDeliveries(query: DeliveryQuery, now: number): Promise<number> {
    let n = 0;

    for (const d of this.deliveries.values()) {
      if (!matches(d, query)) continue;

      if (d.status === 'pending' && d.lockedUntil !== null && d.lockedUntil > now) continue;

      Object.assign(d, {
        status: 'pending',
        attempts: 0,
        nextAttemptAt: now,
        failureReason: null,
        completedAt: null,
        lockedBy: null,
        lockedUntil: null,
        updatedAt: now,
      });
      n++;
    }

    return n;
  }

  async stats(tenant: string | undefined, now: number): Promise<WebhookDeliveryStats> {
    const s: WebhookDeliveryStats = {
      pending: 0,
      due: 0,
      leased: 0,
      succeeded: 0,
      failed: 0,
      lagMs: 0,
    };

    for (const d of this.deliveries.values()) {
      if (tenant !== undefined && d.tenant !== tenant) continue;

      if (d.status === 'succeeded') s.succeeded++;
      else if (d.status === 'failed') s.failed++;
      else {
        s.pending++;
        const leased = d.lockedUntil !== null && d.lockedUntil > now;

        if (leased) s.leased++;
        else if ((d.nextAttemptAt ?? 0) <= now) {
          s.due++;
          s.lagMs = Math.max(s.lagMs, now - (d.nextAttemptAt ?? now));
        }
      }
    }

    return s;
  }

  async prune(before: number, limit: number): Promise<number> {
    let n = 0;

    for (const d of this.deliveries.values()) {
      if (n >= limit) break;

      if (d.status === 'pending' || d.completedAt === null || d.completedAt > before) continue;

      this.deliveries.delete(d.id);
      this.attempts.delete(d.id);
      n++;
    }

    const used = new Set([...this.deliveries.values()].map((d) => d.messageId));

    for (const id of this.messages.keys()) if (!used.has(id)) this.messages.delete(id);

    return n;
  }
}
