export interface SentReceipt {
  /** The provider's idempotency key: the outbox message id. */
  id: string;
  orderId: string;
  email: string;
}

export type GatewayStatus = 'up' | 'down';
