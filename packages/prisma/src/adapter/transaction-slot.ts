import { AsyncLocalStorage } from 'node:async_hooks';
import type { SQL } from 'bun';

/**
 * @internal Where `PrismaBunSql` leaves the Bun.sql `sql.begin()` handle of the transaction it
 * starts, for the `$transaction()` call that asked for it. `PrismaTransactionHost` opens a
 * slot around its `$transaction()` call, so `host.sql` and `Outbox.add(host.tx)` reach Bun's
 * handle under Prisma's transaction.
 */
export interface TransactionSlot {
  sql?: SQL;
}

export const transactionSlots = new AsyncLocalStorage<TransactionSlot>();
