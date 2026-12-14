export interface CreatePayment {
  orderId: number;
  amountCents: number;
  currency: string;
  /** The provider returns the same payment for the same key, so a retry never charges twice. */
  idempotencyKey: string;
}

export interface CreatedPayment {
  providerPaymentId: string;
  /** Where the customer enters their card details, on the provider's site. */
  checkoutUrl: string;
}

/** The payment provider's API, as the app needs it. Also the injection token. */
export abstract class PaymentGateway {
  abstract createPayment(input: CreatePayment): Promise<CreatedPayment>;
}
