/** Thrown by work a transaction left running (a timer) that uses it after it ended. */
export class TransactionFinishedError extends Error {
  constructor(dataSource: string, what: string) {
    super(`The "${dataSource}" TypeORM transaction already finished: ${what}`);
    this.name = 'TransactionFinishedError';
  }
}
