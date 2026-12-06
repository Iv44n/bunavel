import type { OutboxTransaction } from '../outbox.types';
import type { InboxResult } from './inbox-result.interface';
import type { OutboxMessage } from './outbox-message.interface';

export interface OnOutboxMessageOptions {
  /**
   * Names this handler's inbox: required, and must stay the same across deploys (renaming
   * it forgets which messages it handled). Unique per topic.
   */
  consumer: string;
  /**
   * Default true: a message this consumer already handled is skipped, so a redelivery runs
   * it once. False runs it on every delivery.
   */
  inbox?: boolean;
}

/** The second argument of an `@OnOutboxMessage` handler. */
export interface OutboxHandlerContext<P = unknown> {
  readonly message: OutboxMessage<P>;
  readonly consumer: string;
  readonly attempt: number;
  /** Aborts at `relay.publishTimeout`: pass it to fetch and long work. */
  readonly signal: AbortSignal;
  /**
   * Record this message in the inbox inside your transaction, then run `work`: the record
   * and your writes commit together, so a same-database handler takes effect exactly once.
   * Resolves `{ duplicate: true }` without running `work` when it already committed.
   */
  processInTransaction<T>(
    tx: OutboxTransaction,
    work: (tx: OutboxTransaction) => T | Promise<T>,
  ): Promise<InboxResult<T>>;
}

/** @internal One `@OnOutboxMessage` method, as the decorator records it. */
export interface HandlerDef {
  key: string | symbol;
  topic: string;
  consumer: string;
  inbox: boolean;
  owner: object;
}

/** @internal A discovered handler, bound to its instance. */
export interface BoundHandler {
  topic: string;
  consumer: string;
  inbox: boolean;
  name: string;
  run(payload: unknown, context: OutboxHandlerContext): unknown;
}
