import type { SQL } from 'bun';

/** Milliseconds, or a string such as `'500ms'`, `'30s'`, `'5m'`, `'1h'`, `'7d'`. */
export type Duration = number | `${number}${'ms' | 's' | 'm' | 'h' | 'd'}`;

/** The databases the outbox runs on, as Bun.sql names its adapters. */
export type OutboxDialectName = 'postgres' | 'mysql' | 'sqlite';

/** A row's state: waiting (or leased by a relay), published, or dead-lettered. */
export type OutboxStatus = 'pending' | 'published' | 'dead';

/**
 * Why a message was dead-lettered: `'exhausted'` (it failed `retry.attempts` times) or
 * `'rejected'` (a `NonRetryableMessageError`, or `retry.retryIf` returned false).
 */
export type DeadLetterReason = 'exhausted' | 'rejected';

/** A transaction handle from `sql.begin()` (or a savepoint's). */
export type OutboxTransaction = SQL;

/**
 * What `Outbox.add()` writes in: a `sql.begin()` handle, a Drizzle transaction on its
 * `bun-sql` drivers, or a Prisma transaction client a `PrismaTransactionHost` opened on
 * `PrismaBunSql` (the handle under it is used).
 */
export type OutboxTransactionLike =
  | OutboxTransaction
  | { transaction(...args: never[]): unknown }
  | { $transaction(...args: never[]): unknown };

/** String headers carried with a message to its publisher. */
export type OutboxHeaders = Record<string, string>;
