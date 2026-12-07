/** The connection closed with bytes still queued for it. */
export class WriterClosedError extends Error {
  constructor() {
    super('The connection closed before everything queued was sent');
    this.name = 'WriterClosedError';
  }
}
