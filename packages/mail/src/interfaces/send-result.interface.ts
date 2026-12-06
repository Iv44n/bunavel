/** The outcome of one sent message. */
export interface SendResult {
  /** The provider's message id, if it returned one. */
  readonly id: string | undefined;
  /** Name of the transport that sent it (not the first one if it fell back). */
  readonly transport: string;
  readonly idempotencyKey: string;
  /** Attempts made in all, across transports. */
  readonly attempts: number;
  readonly response?: unknown;
}
