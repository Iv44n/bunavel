import type { WebhookDeliveryStats } from './delivery.interface';

/*
 * The store contract. Every time is epoch ms from the package's clock (`Date.now()`), passed
 * in by the caller, so tests can move time and every store agrees. No method takes the
 * caller's transaction: dispatch joins it through the outbox, and everything after commit
 * runs on the store's own connection.
 */

/** An endpoint row. `secret` and `previousSecret` are as stored (sealed when encryption is on). */
export interface EndpointRow {
  id: string;
  tenant: string;
  url: string;
  description: string | null;
  eventTypes: string[];
  enabled: boolean;
  disabledReason: string | null;
  disabledAt: number | null;
  secret: string;
  previousSecret: string | null;
  previousSecretExpiresAt: number | null;
  failingSince: number | null;
  /** 429/502/503/504 pause the endpoint's deliveries until then. */
  pausedUntil: number | null;
  metadata: Record<string, string>;
  createdAt: number;
  updatedAt: number;
}

/** A dispatched message: the exact body every delivery of it sends. */
export interface MessageRow {
  id: string;
  tenant: string;
  type: string;
  body: string;
  createdAt: number;
}

export interface DeliveryRow {
  id: string;
  messageId: string;
  endpointId: string;
  tenant: string;
  type: string;
  status: 'pending' | 'succeeded' | 'failed';
  attempts: number;
  nextAttemptAt: number | null;
  lockedUntil: number | null;
  lockedBy: string | null;
  lastStatusCode: number | null;
  lastError: string | null;
  failureReason: string | null;
  createdAt: number;
  updatedAt: number;
  completedAt: number | null;
}

export interface AttemptRow {
  deliveryId: string;
  n: number;
  startedAt: number;
  durationMs: number;
  statusCode: number | null;
  ok: boolean;
  error: string | null;
  response: string | null;
}

/** The new state of a delivery after an attempt. */
export interface DeliveryUpdate {
  status: 'pending' | 'succeeded' | 'failed';
  nextAttemptAt: number | null;
  lastStatusCode: number | null;
  lastError: string | null;
  failureReason: string | null;
  completedAt: number | null;
}

export interface DeliveryQuery {
  tenant?: string;
  ids?: readonly string[];
  endpointId?: string;
  status?: 'pending' | 'succeeded' | 'failed';
  type?: string;
  since?: number;
  limit?: number;
  after?: string;
}

/** An endpoint's stored (possibly sealed) secrets. */
export interface SecretPair {
  secret: string;
  previousSecret: string | null;
}

export type EndpointPatch = Partial<Omit<EndpointRow, 'id' | 'tenant' | 'createdAt'>>;

/**
 * Where endpoints, messages, deliveries and attempts live. Built in: `MemoryWebhookStore` and
 * `SqlWebhookStore` (Postgres, MySQL, SQLite on Bun.sql). Implement it for anything else.
 */
export interface WebhookStore {
  /** Create or check the schema. Called once at boot. */
  init?(): Promise<void>;
  /** True for stores that forget everything on restart (refused in production by default). */
  readonly inMemory?: boolean;

  insertEndpoint(row: EndpointRow): Promise<void>;
  /** With `tenant` undefined, any tenant's. */
  getEndpoint(id: string, tenant?: string): Promise<EndpointRow | undefined>;
  /** Newest first. With `tenant` undefined, every tenant's (used by re-encryption). */
  listEndpoints(
    tenant: string | undefined,
    page: { limit: number; after?: string },
  ): Promise<EndpointRow[]>;
  /** Applies the patch; resolves the row after it, or undefined if it doesn't exist. */
  updateEndpoint(id: string, patch: EndpointPatch): Promise<EndpointRow | undefined>;
  /**
   * Replace an endpoint's stored secrets only if they still equal `expected` (compare and
   * swap). False, and nothing written, when another writer changed them first.
   */
  swapSecrets(id: string, expected: SecretPair, next: SecretPair): Promise<boolean>;
  /**
   * Apply `patch` only while the stored `failingSince` still equals `failingSince` (and
   * `enabled` / `pausedUntil` theirs, when given). False, and nothing written, otherwise.
   */
  updateEndpointIf(
    id: string,
    expected: { failingSince: number | null; enabled?: boolean; pausedUntil?: number | null },
    patch: EndpointPatch,
  ): Promise<boolean>;
  deleteEndpoint(id: string, tenant: string): Promise<boolean>;
  /** The enabled endpoints of a tenant (subscriptions are matched by the caller). */
  enabledEndpoints(tenant: string): Promise<EndpointRow[]>;

  /**
   * Store the message (once) and one pending delivery per endpoint id, due at `now`.
   * Idempotent: running it again for the same message creates nothing new. A stored message
   * with the same id but another tenant, type or body throws WebhookMessageConflictError.
   */
  createDeliveries(
    message: MessageRow,
    endpointIds: readonly string[],
    now: number,
  ): Promise<number>;
  getMessage(id: string): Promise<MessageRow | undefined>;
  /**
   * Lease up to `batch` due pending deliveries to `token` until `now + leaseMs`, skipping
   * ones another worker holds; bumps their `attempts`. Resolves the leased rows.
   */
  claimDeliveries(
    batch: number,
    leaseMs: number,
    token: string,
    now: number,
  ): Promise<DeliveryRow[]>;
  /**
   * Record an attempt and the delivery's new state, fenced: false (and nothing written) if
   * `token` no longer holds the lease.
   */
  completeAttempt(
    id: string,
    token: string,
    update: DeliveryUpdate,
    attempt: AttemptRow | undefined,
    now: number,
  ): Promise<boolean>;
  /**
   * Hand leased deliveries back, due at `nextAttemptAt` (default: now). Uncharged (the
   * claim's attempt is refunded) unless `charge`: then the attempt still counts, so a
   * delivery whose result can't be recorded is eventually exhausted instead of retried forever.
   */
  releaseDeliveries(
    ids: readonly string[],
    token: string,
    now: number,
    nextAttemptAt?: number,
    charge?: boolean,
  ): Promise<number>;
  /** Fail every pending delivery of an endpoint. Resolves their ids. */
  failPending(endpointId: string, reason: string, now: number): Promise<string[]>;

  listDeliveries(query: DeliveryQuery): Promise<DeliveryRow[]>;
  getDelivery(id: string, tenant?: string): Promise<DeliveryRow | undefined>;
  listAttempts(deliveryId: string): Promise<AttemptRow[]>;
  /**
   * Start a new round for the deliveries matching `query` that aren't being sent now:
   * pending, due now, attempts reset. Resolves how many.
   */
  retryDeliveries(query: DeliveryQuery, now: number): Promise<number>;
  stats(tenant: string | undefined, now: number): Promise<WebhookDeliveryStats>;
  /**
   * Delete up to `limit` finished deliveries completed at or before `before`, their attempts, and
   * messages no delivery uses any more. Never pending ones. Resolves deliveries deleted.
   */
  prune(before: number, limit: number): Promise<number>;
}
