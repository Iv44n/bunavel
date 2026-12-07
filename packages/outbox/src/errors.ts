/** Base class of every error this package throws. None carries an HTTP status. */
export class OutboxError extends Error {
  override name = 'OutboxError';
}

const GOT = {
  connection: 'got the connection itself',
  database:
    "got a Drizzle database, or a transaction whose Bun.sql handle isn't a sql.begin() one (pass the transaction, not the database; Drizzle's v1 MySQL driver runs transactions on a reserved connection, which can't carry outbox writes)",
  unknown:
    'got something with no Bun.sql handle (a Drizzle transaction has one only on its bun-sql drivers, as session.client; a Prisma transaction only when PrismaTransactionHost opened it on PrismaBunSql)',
} as const;

/**
 * `add()` or `processInTransaction()` got a client that isn't a `sql.begin()` transaction (or
 * a Drizzle transaction on one).
 */
export class OutboxTransactionRequiredError extends OutboxError {
  override name = 'OutboxTransactionRequiredError';
  constructor(where: string, got: keyof typeof GOT = 'connection') {
    super(
      `${where} needs the transaction handle of sql.begin((tx) => ...) or a Drizzle transaction on Bun.sql, so the message commits or rolls back with your writes; ${GOT[got]}`,
    );
  }
}

/** A publish took longer than `relay.publishTimeout`. Counts as a failed attempt. */
export class OutboxPublishTimeoutError extends OutboxError {
  override name = 'OutboxPublishTimeoutError';
  constructor(
    readonly messageId: string,
    readonly timeoutMs: number,
  ) {
    super(`publishing outbox message ${messageId} took longer than ${timeoutMs}ms`);
  }
}

/**
 * No publisher took the message: no `@OnOutboxMessage` handler for its topic in this process
 * and no route. Retried, not dead-lettered (a rolling deploy may add the handler).
 */
export class OutboxNoHandlerError extends OutboxError {
  override name = 'OutboxNoHandlerError';
  constructor(
    readonly topic: string,
    detail: string,
  ) {
    super(`outbox message on "${topic}": ${detail}`);
  }
}

/** The outbox tables are missing or don't match (with `ensureSchema: false`), or creating them failed. */
export class OutboxSchemaError extends OutboxError {
  override name = 'OutboxSchemaError';
}

/** Throw from a publisher or handler to dead-letter the message at once (reason `rejected`). */
export class NonRetryableMessageError extends OutboxError {
  override name = 'NonRetryableMessageError';
}
