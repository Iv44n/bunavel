import { PaymentGateway, type CreatePayment, type CreatedPayment } from './payment-gateway';

/**
 * Stands in for the provider in development and tests. It keeps payments in memory, keyed
 * by idempotency key like a real provider. Webhooks for them are sent by
 * scripts/simulate-payment.ts (by hand) or signed in the tests.
 */
export class FakePaymentGateway extends PaymentGateway {
  private readonly payments = new Map<string, CreatedPayment>();

  async createPayment(input: CreatePayment): Promise<CreatedPayment> {
    let payment = this.payments.get(input.idempotencyKey);

    if (!payment) {
      const providerPaymentId = `pay_${Bun.randomUUIDv7().replaceAll('-', '')}`;

      payment = { providerPaymentId, checkoutUrl: `https://pay.example.test/${providerPaymentId}` };
      this.payments.set(input.idempotencyKey, payment);
    }

    return payment;
  }
}
