/**
 * What this package needs of a Prisma client, whatever your schema generated: connecting,
 * raw queries for pings, and interactive transactions. A generated `PrismaClient` (and one
 * from `$extends()`) fits, so the package works with yours without importing it.
 */
export interface PrismaClientLike {
  $connect(): Promise<void>;
  $disconnect(): Promise<void>;
  $executeRawUnsafe(query: string, ...values: unknown[]): Promise<number>;
  $transaction(...args: never[]): unknown;
}

/** A generated `PrismaClient` class: `new PrismaClient({ adapter, ... })`. */
export type PrismaClientClass<P extends PrismaClientLike = PrismaClientLike> = new (
  options: never,
) => P;

/** The transaction client a client's `$transaction(fn)` callback receives. */
export type PrismaTransactionOf<P> = P extends {
  $transaction<R>(fn: (tx: infer T) => Promise<R>, ...rest: never[]): unknown;
}
  ? T
  : P extends { $transaction(fn: (tx: infer T) => never, ...rest: never[]): unknown }
    ? T
    : never;

/** The options a client's interactive `$transaction(fn, options)` takes. */
export interface PrismaTransactionConfig {
  /** `Prisma.TransactionIsolationLevel`: `'Serializable'`, `'RepeatableRead'`... */
  isolationLevel?: string;
  /** ms to wait for a connection to start the transaction (Prisma's default 2000). */
  maxWait?: number;
  /** ms the transaction may run before Prisma rolls it back (Prisma's default 5000). */
  timeout?: number;
}

/** The client, or the transaction in progress: what `PrismaTransactionHost.tx` returns. */
export type PrismaClientOf<P> = P | PrismaTransactionOf<P>;

/**
 * How a transaction relates to one already running (in the same host):
 * - `required` (default): join it, or start one.
 * - `nested`: a savepoint in it (rolls back alone), or start one.
 * - `requiresNew`: always a new transaction on its own connection.
 */
export type Propagation = 'required' | 'nested' | 'requiresNew';
