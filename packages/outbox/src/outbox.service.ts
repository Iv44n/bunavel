import type { SQL } from 'bun';
import { inject } from '@bunavel/core';
import { OutboxStore } from './dialects/outbox-store';
import type { OutboxMessageInput } from './interfaces/outbox-message.interface';
import type { OutboxStats } from './interfaces/outbox-stats.interface';
import { OUTBOX_OPTIONS } from './outbox.constants';
import type { OutboxTransaction, OutboxTransactionLike } from './outbox.types';
import { OutboxRelay } from './relay/outbox.relay';
import { buildRow } from './utils/build-row';
import { transactionHandle } from './utils/transaction-handle';

/**
 * The producing side (Nest's `Outbox`): `inject(Outbox)`.
 *
 *   await sql.begin(async (tx) => {
 *     await tx`insert into orders ${tx(order)}`;
 *     await outbox.add(tx, { topic: 'order.placed', key: order.id, payload: order });
 *   });
 *
 * The message is a row in the same transaction as your writes: it commits with them, or
 * rolls back with them, and the relay publishes it after commit.
 */
export class Outbox {
  private readonly options = inject(OUTBOX_OPTIONS);
  private readonly store = inject(OutboxStore);
  private readonly relay = inject(OutboxRelay);

  /** The Bun SQL client the outbox tables live on (for `sql.begin()`). */
  get sql(): SQL {
    return this.store.sql;
  }

  /**
   * Write messages in `tx`, the handle of `sql.begin((tx) => ...)` (a savepoint's works
   * too), or a Drizzle transaction on Bun.sql (`db.transaction((tx) => ...)`, a savepoint's,
   * or `DrizzleTransactionHost.tx` inside one). Resolves their ids. On Postgres it also sends `NOTIFY` in the transaction, which
   * the server delivers on commit (and drops on rollback), waking listening relays.
   */
  async add(
    transaction: OutboxTransactionLike,
    messages: OutboxMessageInput | readonly OutboxMessageInput[],
  ): Promise<string[]> {
    const tx = transactionHandle(transaction, 'Outbox.add');
    const list = Array.isArray(messages) ? messages : [messages as OutboxMessageInput];
    const rows = list.map(buildRow);
    if (rows.length === 0) return [];
    await this.store.insert(tx, rows);
    if (this.store.dialect.supportsListen && this.options.relay.listen !== false)
      await tx.notify(this.options.relay.channel);
    return rows.map((r) => r.id);
  }

  /**
   * `sql.begin(fn)` on the outbox's client, then wake this process's relay once it commits
   * (MySQL and SQLite have no NOTIFY, so this saves waiting for the next poll there).
   */
  async transaction<T>(fn: (tx: OutboxTransaction) => T | Promise<T>): Promise<T> {
    const result = await this.store.sql.begin(async (tx) => fn(tx));
    this.notify();
    return result as T;
  }

  /** Wake this process's relay now instead of at its next poll (call after commit). */
  notify(): void {
    this.relay.notify();
  }

  /** Backlog: pending, ready, in flight and dead counts, oldest pending age and lag. */
  stats(): Promise<OutboxStats> {
    return this.store.stats();
  }
}
