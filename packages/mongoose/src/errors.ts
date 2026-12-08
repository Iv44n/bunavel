/** Thrown by work a transaction left running (a timer) that uses it after it ended. */
export class TransactionFinishedError extends Error {
  constructor(connection: string, what: string) {
    super(`The "${connection}" Mongoose transaction already finished: ${what}`);
    this.name = 'TransactionFinishedError';
  }
}

/** A transaction on a server that can't run one: a standalone `mongod`. */
export class TransactionsUnsupportedError extends Error {
  constructor(connection: string, cause: unknown) {
    super(
      `The "${connection}" Mongoose connection can't run transactions: they need a replica set` +
        ' or a sharded cluster (a single-node replica set works for development)',
      { cause },
    );
    this.name = 'TransactionsUnsupportedError';
  }
}
