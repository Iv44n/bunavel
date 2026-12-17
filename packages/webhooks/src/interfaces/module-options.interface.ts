import type { SQL } from 'bun';
import type { ModuleImport, Token } from '@bunavel/core';
import type { Duration } from '../webhooks.types';
import type { WebhookEvent } from './events.interface';
import type { WebhooksLogger } from './logger.interface';
import type { WebhookReceiverOptions } from './receiver.interface';
import type { WebhookStore } from './store.interface';
import type { WebhookResponse, WebhookTransport } from './transport.interface';

/** The Bun.sql store's options. */
export interface SqlWebhookStoreOptions {
  /** A Bun SQL client. Default: SqlModule's (`connection` names one), else the outbox's client. */
  sql?: SQL;
  connection?: string;
  /** Table name prefix (`<prefix>endpoints`, ...). Default `'bunavel_webhook_'`. Postgres may add `schema.`. */
  prefix?: string;
  /** Create or upgrade the tables at boot. Default true unless NODE_ENV=production. */
  migrate?: boolean;
}

export interface WebhookBackoffOptions {
  /** First retry delay. Default `'10s'`. */
  delay?: Duration;
  /** Multiplier per attempt. Default 3. */
  factor?: number;
  /** Cap. Default `'8h'`. */
  maxDelay?: Duration;
}

export interface WebhookRetryOptions {
  /** Attempts per round, the first included. Default 13 (with the default backoff, about 2 days). */
  attempts?: number;
  backoff?: WebhookBackoffOptions;
  /** Return false to fail at once (reason `rejected`). */
  retryIf?: (response: WebhookResponse | undefined, error: unknown, attempt: number) => boolean;
}

export interface WebhookDeliveryOptions {
  /** Per attempt. Default `'15s'`. */
  timeout?: Duration;
  /** Allow http:// endpoints. Default false. */
  allowHttp?: boolean;
  /** Allow loopback, private, link-local and unique-local addresses (never cloud metadata). Default false. */
  allowPrivateNetworks?: boolean;
  /** CIDRs allowed even though they're private (`['10.1.2.0/24']`). Metadata stays blocked. */
  allowedAddresses?: readonly string[];
  /** Response bytes kept per attempt. Default 4096. */
  maxResponseSize?: number;
  /** Default `'bunavel-webhooks/1'`. */
  userAgent?: string;
  /** Largest body `dispatch()` accepts, in bytes. Default 256 KiB. */
  maxPayloadSize?: number;
}

export interface WebhookWorkerOptions {
  /** Run the delivery worker in this process. Default true. */
  enabled?: boolean;
  /** How often an idle worker looks for due deliveries. Default `'1s'`. */
  pollInterval?: Duration;
  /** Deliveries claimed per round. Default 50. */
  batchSize?: number;
  /** Requests in flight at once. Default 10. */
  concurrency?: number;
  /** How long a claim is held before another worker may take it over. Default `'1m'`. */
  lease?: Duration;
  /** Max wait on shutdown for requests in flight. Default `'10s'`. */
  shutdownTimeout?: Duration;
}

export interface WebhooksModuleOptions {
  /** The message types this app sends. `dispatch()` and subscriptions refuse others. */
  eventTypes?: readonly string[];
  /**
   * Where endpoints and deliveries live: Bun.sql options (Postgres, MySQL or SQLite), a
   * `WebhookStore`, or omitted for memory (refused in production unless `allowInMemoryStorage`).
   */
  store?: SqlWebhookStoreOptions | WebhookStore;
  allowInMemoryStorage?: boolean;
  /** The outbox topic dispatch writes. Default `'bunavel.webhooks.dispatch'`. */
  outbox?: { topic?: string };
  /** false for a receive-only service: no dispatch, no worker, no outbox needed. Default true. */
  outgoing?: boolean;
  retry?: WebhookRetryOptions;
  /** Disable an endpoint whose every attempt failed for this long. Default `'5d'`; false never. */
  disableEndpointAfter?: Duration | false;
  /** How long the old secret keeps signing after `rotateSecret()`. Default `'24h'`. */
  secretRotationOverlap?: Duration;
  /**
   * Encrypt endpoint secrets at rest with AES-256-GCM. Keys are 32 bytes, base64 or hex: the
   * first encrypts, all decrypt (rotate by putting the new key first).
   */
  encryption?: { keys: readonly string[] };
  delivery?: WebhookDeliveryOptions;
  worker?: WebhookWorkerOptions;
  /** Replace the HTTP transport (tests: `FakeWebhookReceiver` from `bunavel/webhooks/testing`). */
  transport?: WebhookTransport;
  /** Incoming senders by name, for `@VerifyWebhook(name)`. */
  receivers?: Record<string, WebhookReceiverOptions>;
  onEvent?: (event: WebhookEvent) => void;
  logger?: WebhooksLogger;
}

export interface WebhooksModuleAsyncOptions {
  imports?: ModuleImport[];
  inject?: Token[];
  useFactory: (...deps: never[]) => WebhooksModuleOptions | Promise<WebhooksModuleOptions>;
}
