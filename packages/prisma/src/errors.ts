/** Thrown by what needs a transaction in progress (`host.sql`) outside one. */
export class NoTransactionError extends Error {
  constructor(connection: string, what: string) {
    super(`${what} needs a transaction of the "${connection}" Prisma client in progress`);
    this.name = 'NoTransactionError';
  }
}

/** Thrown by work a transaction left running (a timer) that uses it after it ended. */
export class TransactionFinishedError extends Error {
  constructor(connection: string, what: string) {
    super(`The "${connection}" Prisma transaction already finished: ${what}`);
    this.name = 'TransactionFinishedError';
  }
}
