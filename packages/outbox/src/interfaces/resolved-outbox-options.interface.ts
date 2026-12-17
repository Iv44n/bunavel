import type { SQL } from 'bun';
import type { OutboxEvent } from './outbox-event.interface';
import type { OutboxLogger } from './outbox-logger.interface';
import type { OutboxMessage } from './outbox-message.interface';
import type { OutboxPublisherInput } from './outbox-publisher.interface';

/** @internal The options with defaults applied and durations in ms. */
export interface ResolvedOutboxOptions {
  readonly sql: SQL | undefined;
  readonly connection: string | undefined;
  readonly table: string;
  readonly inboxTable: string;
  /** Neither `table` nor `inboxTable` was given. */
  readonly defaultTables: boolean;
  readonly ensureSchema: boolean;
  readonly publishers: Readonly<Record<string, OutboxPublisherInput>>;
  readonly route: ((message: OutboxMessage) => string | undefined) | undefined;
  readonly relay: {
    readonly enabled: boolean;
    readonly pollInterval: number;
    readonly batchSize: number;
    readonly concurrency: number;
    readonly lease: number;
    readonly publishTimeout: number;
    readonly listen: boolean | undefined;
    readonly channel: string;
    readonly leader: string | undefined;
    readonly shutdownTimeout: number;
  };
  readonly retry: {
    readonly attempts: number;
    readonly backoff: (attempt: number, error: unknown) => number;
    readonly retryIf:
      ((error: unknown, attempt: number, message: OutboxMessage) => boolean) | undefined;
  };
  readonly retention: {
    readonly published: number;
    readonly inbox: number | undefined;
    readonly interval: number;
    readonly batch: number;
  };
  readonly onEvent: ((event: OutboxEvent) => void) | undefined;
  readonly logger: OutboxLogger;
}
