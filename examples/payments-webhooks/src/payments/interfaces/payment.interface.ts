/** `refund_due`: the provider took the money for an order that was cancelled meanwhile. */
export type PaymentStatus = 'pending' | 'succeeded' | 'failed' | 'mismatch' | 'refund_due';

export interface Payment {
  orderId: number;
  providerPaymentId: string;
  amountCents: number;
  currency: string;
  status: PaymentStatus;
  checkoutUrl: string;
}
