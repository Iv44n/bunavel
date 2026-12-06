import type { Duration, OutboxHeaders } from '../outbox.types';

/** What `outbox.add(tx, message)` takes. */
export interface OutboxMessageInput<P = unknown> {
  /** Routes the message to a publisher and names it there (job name, event name). */
  topic: string;
  /** Serialized with JSON.stringify when add() runs: later changes to the object don't count. */
  payload: P;
  /**
   * Messages with the same key are published one at a time, in commit order. Writers of one
   * key wait for each other's commit (a transaction-scoped lock), so commit order is seq order.
   */
  key?: string;
  /** String headers for the publisher. */
  headers?: OutboxHeaders;
  /** Your own unique id (at most 64 characters). Default: a UUIDv7. Consumers dedup by it. */
  id?: string;
  /** Earliest publish time (this host's clock). Not with `delay`. */
  availableAt?: Date | number;
  /** Publish no sooner than this after the transaction (the database's clock). Not with `availableAt`. */
  delay?: Duration;
}

/** A message as the relay hands it to a publisher (and dead letters list it). */
export interface OutboxMessage<P = unknown> {
  readonly id: string;
  readonly topic: string;
  readonly key: string | undefined;
  readonly payload: P;
  readonly headers: OutboxHeaders;
  readonly createdAt: Date;
  /** This delivery's attempt, from 1. */
  readonly attempt: number;
}
