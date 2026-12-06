import type { SQL } from 'bun';
import type { ModuleImport, Token } from '@bunavel/core';
import type { Duration } from '../outbox.types';
import type { OutboxEvent } from './outbox-event.interface';
import type { OutboxLogger } from './outbox-logger.interface';
import type { OutboxMessage } from './outbox-message.interface';
import type { OutboxPublisherInput } from './outbox-publisher.interface';

export interface OutboxRelayOptions {
  /** Run the relay in this process. Default true; API-only instances set false. */
  enabled?: boolean;
  /** How often an idle relay looks for due messages. Default `'1s'`. */
  pollInterval?: Duration;
  /** Messages claimed per round. Default 100. */
  batchSize?: number;
  /** Publishes running at once within a round. Default 10. */
  concurrency?: number;
  /** How long a claim is held before another relay may take the message over. Default `'30s'`. */
  lease?: Duration;
  /** Max time for one publish (counts as a failed attempt). Default `lease / 3`; at most 80% of `lease`. */
  publishTimeout?: Duration;
  /**
   * Postgres only: wake on `LISTEN` when a transaction with outbox messages commits (it
   * sends `NOTIFY` in the transaction). Default true there. Polling still runs as a fallback.
   */
  listen?: boolean;
  /** The LISTEN/NOTIFY channel. Default `<table>_ready`. */
  channel?: string;
  /**
   * Run the relay on one instance at a time, through `@bunavel/locks` leader election
   * (LocksModule must be registered). `true` uses the key `outbox-relay:<table>`.
   */
  leader?: boolean | string;
  /** Max wait on shutdown for publishes in flight; then their signals abort. Default `'10s'`. */
  shutdownTimeout?: Duration;
}

export interface OutboxBackoffOptions {
  /** First retry delay. Default `'1s'`. */
  delay?: Duration;
  /** Multiplier per attempt. Default 2. */
  factor?: number;
  /** Cap. Default `'5m'`. */
  maxDelay?: Duration;
  /** Default `'equal'` (half fixed, half random); `'full'` is 0..delay; `'none'` is exact. */
  jitter?: 'equal' | 'full' | 'none';
}

export interface OutboxRetryOptions {
  /** Publish attempts, the first included, before dead-lettering. Default 20; false means 1. */
  attempts?: number | false;
  /** Delay before each retry: options, or a function of the attempt that failed and its error. */
  backoff?: OutboxBackoffOptions | ((attempt: number, error: unknown) => Duration);
  /** Return false to dead-letter at once (reason `rejected`). */
  retryIf?: (error: unknown, attempt: number, message: OutboxMessage) => boolean;
}

export interface OutboxRetentionOptions {
  /** How long published rows are kept. Default `'1d'`; 0 deletes each row once published. */
  published?: Duration | 0;
  /** Prune inbox records older than this. Default: kept (prune with `inbox.prune()`). */
  inbox?: Duration | false;
  /** How often the relay sweeps. Default `'5m'`. */
  interval?: Duration;
  /** Rows deleted per statement. Default 1000. */
  batch?: number;
}

export interface OutboxModuleOptions {
  /** A Bun SQL client. Default: SqlModule's connection (`connection` picks a named one), else Bun's `sql`. */
  sql?: SQL;
  connection?: string;
  /** Message table, optionally `schema.name` on Postgres. Default `'outbox_messages'`. */
  table?: string;
  /** Inbox table. Default `'outbox_inbox'`. */
  inboxTable?: string;
  /**
   * Create the tables at boot if missing (dev). Default true unless NODE_ENV=production;
   * otherwise boot checks they exist. Production schemas come from `outboxSchemaSql()`.
   */
  ensureSchema?: boolean;
  /**
   * Where messages go, by name: `queuePublisher()`, `inngestPublisher()`,
   * `eventsPublisher()`, a function or your own. `local` (the `@OnOutboxMessage` handlers) is
   * built in.
   */
  publishers?: Record<string, OutboxPublisherInput>;
  /**
   * Picks the publisher of a message. Default: `local` when a handler has its topic, else the
   * only publisher configured. No publisher retries the message (OutboxNoHandlerError).
   */
  route?: (message: OutboxMessage) => string | undefined;
  relay?: OutboxRelayOptions;
  retry?: OutboxRetryOptions;
  retention?: OutboxRetentionOptions;
  /** Every relay event (published, retry-scheduled, dead-lettered, lease-lost): metrics go here. */
  onEvent?: (event: OutboxEvent) => void;
  logger?: OutboxLogger;
}

export interface OutboxModuleAsyncOptions {
  /** Modules whose exports the factory needs (Nest's forRootAsync convention). */
  imports?: ModuleImport[];
  inject?: Token[];
  useFactory: (...deps: never[]) => OutboxModuleOptions | Promise<OutboxModuleOptions>;
}
