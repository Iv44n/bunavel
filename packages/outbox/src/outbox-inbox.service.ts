import type { SQL } from 'bun';
import { inject } from '@bunavel/core';
import { OutboxStore } from './dialects/outbox-store';
import type { InboxResult } from './interfaces/inbox-result.interface';
import { MAX_ID_LENGTH, MAX_NAME_LENGTH } from './outbox.constants';
import type { Duration, OutboxTransaction, OutboxTransactionLike } from './outbox.types';
import { transactionHandle } from './utils/transaction-handle';
import { toMs } from './utils/to-ms';

/**
 * The receiving side (Nest's `OutboxInbox`): an idempotent consumer records each message
 * id it processed, per consumer name, and skips ids it has seen. `inject(OutboxInbox)` in
 * the service that consumes messages (a BullMQ processor, an Inngest function, a listener).
 */
export class OutboxInbox {
  private readonly store = inject(OutboxStore);

  /**
   * Exactly-once for writes in the same database: inserts `(consumer, id)` in your
   * transaction, then runs `work(tx)`. The record commits with your writes, or rolls back
   * with them. A second delivery (even a concurrent one, which waits for the first to commit)
   * finds the record and resolves `{ duplicate: true }` without running `work`. `tx` may be a
   * Drizzle transaction on Bun.sql too; `work` gets back what was passed.
   */
  async processInTransaction<T, X extends OutboxTransactionLike = OutboxTransaction>(
    tx: X,
    consumer: string,
    messageId: string,
    work: (tx: X) => T | Promise<T>,
  ): Promise<InboxResult<T>> {
    const handle = transactionHandle(tx, 'OutboxInbox.processInTransaction');
    check(consumer, messageId);
    const fresh = await this.store.dialect.insertInbox(
      handle,
      this.store.names,
      consumer,
      messageId,
      this.store.now(handle),
    );
    if (!fresh) return { duplicate: true };
    return { duplicate: false, result: await work(tx) };
  }

  /**
   * For side effects outside the database (an email, an API call): skips `work` when the id
   * was recorded, else runs it and records the id once it succeeds. At-least-once: a crash
   * between `work` and the record runs it again, so `work` should be idempotent itself
   * (pass `messageId` as the provider's idempotency key).
   */
  async process<T>(
    consumer: string,
    messageId: string,
    work: () => T | Promise<T>,
  ): Promise<InboxResult<T>> {
    check(consumer, messageId);
    if (await this.has(consumer, messageId)) return { duplicate: true };
    const result = await work();
    await this.record(consumer, messageId);
    return { duplicate: false, result };
  }

  /**
   * Whether `consumer` has recorded `messageId`. Pass a transaction as `client` to read it
   * in that transaction (on SQLite, required inside an open `sql.begin()`).
   */
  has(consumer: string, messageId: string, client?: SQL): Promise<boolean> {
    const read = async (sql: SQL) => {
      const rows = await sql`
        select 1 as ok from ${sql(this.store.names.inbox)}
         where consumer = ${consumer} and message_id = ${messageId}`;
      return rows.length > 0;
    };
    return client ? read(client) : this.store.exec(read);
  }

  /**
   * Record `messageId` for `consumer` (no-op if recorded). True when this call recorded it.
   * Pass a transaction as `client` to record it in that transaction.
   */
  record(consumer: string, messageId: string, client?: SQL): Promise<boolean> {
    check(consumer, messageId);
    const insert = (sql: SQL) =>
      this.store.dialect.insertInbox(
        sql,
        this.store.names,
        consumer,
        messageId,
        this.store.now(sql),
      );
    return client ? insert(client) : this.store.exec(insert);
  }

  /**
   * Forget records older than `olderThan`. A message redelivered after that runs again, so
   * keep it well past `retry` and requeue windows. Returns how many were deleted.
   */
  async prune(olderThan: Duration, batch = 1000): Promise<number> {
    const ms = toMs(olderThan, 'OutboxInbox.prune olderThan');
    let total = 0;
    for (;;) {
      const n = await this.store.deleteInbox(ms, batch);
      total += n;
      if (n < batch) return total;
    }
  }
}

function check(consumer: string, messageId: string): void {
  if (typeof consumer !== 'string' || consumer === '' || consumer.length > MAX_NAME_LENGTH)
    throw new TypeError(
      `OutboxInbox: consumer must be a non-empty string of at most ${MAX_NAME_LENGTH} characters`,
    );
  if (typeof messageId !== 'string' || messageId === '' || messageId.length > MAX_ID_LENGTH)
    throw new TypeError(
      `OutboxInbox: message id must be a non-empty string of at most ${MAX_ID_LENGTH} characters`,
    );
}
