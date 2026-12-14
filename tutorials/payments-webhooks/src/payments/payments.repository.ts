import { Injectable } from 'bunavel';
import { InjectDrizzle } from 'bunavel/drizzle';
import { eq, sql } from 'drizzle-orm';
import type { Db } from '../database/db';
import { paymentEvents, payments } from '../database/schema';
import type { Payment, PaymentStatus } from './interfaces/payment.interface';

/** The columns a `Payment` is made of. */
const payment = {
  orderId: payments.orderId,
  providerPaymentId: payments.providerPaymentId,
  amountCents: payments.amountCents,
  currency: payments.currency,
  status: payments.status,
  checkoutUrl: payments.checkoutUrl,
};

@Injectable()
export class PaymentsRepository {
  @InjectDrizzle() private readonly db!: Db;

  async findByOrder(orderId: number): Promise<Payment | undefined> {
    const [found] = await this.db
      .select(payment)
      .from(payments)
      .where(eq(payments.orderId, orderId));

    return found;
  }

  /**
   * Stores the provider's payment, unless a concurrent request stored it first. No conflict
   * target: the copy collides on both `order_id` and `provider_payment_id`, and either may be
   * the one Postgres reports.
   */
  async insert(input: Omit<Payment, 'status'>): Promise<void> {
    await this.db.insert(payments).values(input).onConflictDoNothing();
  }

  /** Reads a payment and locks its row until the webhook's transaction ends. */
  async lockByProviderId(providerPaymentId: string): Promise<Payment | undefined> {
    const [found] = await this.db
      .select(payment)
      .from(payments)
      .where(eq(payments.providerPaymentId, providerPaymentId))
      .for('update');

    return found;
  }

  async setStatus(providerPaymentId: string, status: PaymentStatus): Promise<void> {
    await this.db
      .update(payments)
      .set({ status, updatedAt: sql`now()` })
      .where(eq(payments.providerPaymentId, providerPaymentId));
  }

  async recordEvent(webhookId: string, type: string, providerPaymentId?: string): Promise<void> {
    await this.db.insert(paymentEvents).values({ webhookId, type, providerPaymentId });
  }
}
