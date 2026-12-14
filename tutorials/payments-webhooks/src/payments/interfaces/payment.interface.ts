import type { paymentStatuses } from '../../database/schema';

/** `refund_due`: the provider took the money for an order that was cancelled meanwhile. */
export type PaymentStatus = (typeof paymentStatuses)[number];

export interface Payment {
  orderId: number;
  providerPaymentId: string;
  amountCents: number;
  currency: string;
  status: PaymentStatus;
  checkoutUrl: string;
}
