import { Injectable, inject } from 'bunavel';
import { Sql } from 'bunavel/sql';
import type { Payment, PaymentStatus } from './interfaces/payment.interface';

@Injectable()
export class PaymentsRepository {
  private readonly sql = inject(Sql);

  async findByOrder(orderId: number): Promise<Payment | undefined> {
    const [payment] = await this.sql<Payment[]>`
      select order_id as "orderId", provider_payment_id as "providerPaymentId",
             amount_cents as "amountCents", currency, status, checkout_url as "checkoutUrl"
      from payments where order_id = ${orderId}`;

    return payment;
  }

  /** Stores the provider's payment, unless a concurrent request stored it first. */
  async insert(payment: Omit<Payment, 'status'>): Promise<void> {
    await this.sql`
      insert into payments (order_id, provider_payment_id, amount_cents, currency, checkout_url)
      values (${payment.orderId}, ${payment.providerPaymentId}, ${payment.amountCents},
              ${payment.currency}, ${payment.checkoutUrl})
      on conflict (order_id) do nothing`;
  }

  /** Reads a payment and locks its row until the webhook's transaction ends. */
  async lockByProviderId(db: Sql, providerPaymentId: string): Promise<Payment | undefined> {
    const [payment] = await db<Payment[]>`
      select order_id as "orderId", provider_payment_id as "providerPaymentId",
             amount_cents as "amountCents", currency, status, checkout_url as "checkoutUrl"
      from payments where provider_payment_id = ${providerPaymentId}
      for update`;

    return payment;
  }

  async setStatus(db: Sql, providerPaymentId: string, status: PaymentStatus): Promise<void> {
    await db`
      update payments set status = ${status}, updated_at = now()
      where provider_payment_id = ${providerPaymentId}`;
  }

  async recordEvent(db: Sql, webhookId: string, type: string, paymentId?: string): Promise<void> {
    await db`
      insert into payment_events (webhook_id, type, provider_payment_id)
      values (${webhookId}, ${type}, ${paymentId ?? null})`;
  }
}
