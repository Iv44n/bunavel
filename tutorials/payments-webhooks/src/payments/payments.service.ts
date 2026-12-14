import { ConflictException, Injectable, NotFoundException, inject } from 'bunavel';
import { InjectDrizzle, Transactional } from 'bunavel/drizzle';
import { InjectLogger, type Logger } from 'bunavel/logger';
import type { IncomingWebhook } from 'bunavel/webhooks';
import type { User } from '../accounts/interfaces/user.interface';
import type { Db } from '../database/db';
import { OrdersService } from '../orders/orders.service';
import type { PaymentEvent } from './dto/payment-event.dto';
import { PaymentGateway } from './gateway/payment-gateway';
import type { Payment } from './interfaces/payment.interface';
import { PaymentsRepository } from './payments.repository';

@Injectable()
export class PaymentsService {
  @InjectLogger() private readonly log!: Logger;
  @InjectDrizzle() private readonly db!: Db;
  private readonly gateway = inject(PaymentGateway);
  private readonly payments = inject(PaymentsRepository);
  private readonly orders = inject(OrdersService);

  /**
   * Creates the order's payment with the provider, or returns the one it already has. The
   * provider call happens outside any transaction, so no row stays locked while it runs, and
   * its idempotency key makes a concurrent or repeated call get the same payment back.
   */
  async start(user: User, orderId: number): Promise<Payment> {
    const order = await this.orders.findOne(user, orderId); // 404 unless it's theirs

    if (order.status !== 'awaiting_payment') {
      throw new ConflictException(`Order is already ${order.status}`);
    }

    const existing = await this.payments.findByOrder(order.id);

    if (existing) return existing;

    const created = await this.gateway.createPayment({
      orderId: order.id,
      amountCents: order.totalCents,
      currency: order.currency,
      idempotencyKey: `order-${order.id}`,
    });

    await this.payments.insert({
      orderId: order.id,
      amountCents: order.totalCents,
      currency: order.currency,
      ...created,
    });

    // Ours, or the one a concurrent request stored first.
    const payment = await this.payments.findByOrder(order.id);

    if (!payment) throw new Error(`The payment of order ${order.id} was not stored`);

    return payment;
  }

  /**
   * Records the webhook's id and applies it, in one transaction: exactly once. Inside the
   * transaction the injected database is that transaction, so `processInTransaction()` writes
   * the id with it, and the repositories' writes join it. A redelivery finds the id and does
   * nothing; a failure rolls both back, so the provider's retry runs it again.
   */
  @Transactional()
  async receive(webhook: IncomingWebhook, event: PaymentEvent): Promise<void> {
    await webhook.processInTransaction(this.db, () => this.apply(webhook.id, event));
  }

  /**
   * Applies one verified webhook. Throwing rolls everything back and answers an error status,
   * so the provider sends it again later.
   */
  private async apply(webhookId: string, event: PaymentEvent): Promise<void> {
    const { paymentId, amount, currency } = event.data;

    await this.payments.recordEvent(webhookId, event.type, paymentId);
    const payment = await this.payments.lockByProviderId(paymentId);

    // The provider can be faster than our insert after createPayment(): a 404 makes it retry.
    if (!payment) throw new NotFoundException(`Unknown payment ${paymentId}`);

    if (event.type === 'payment.failed') {
      // A failure only counts for a pending payment; a late one changes nothing.
      if (payment.status !== 'pending') return;

      await this.payments.setStatus(paymentId, 'failed');
      await this.orders.settle(payment.orderId, false);

      return;
    }

    // A success that was already applied (or flagged) changes nothing.
    if (payment.status !== 'pending' && payment.status !== 'failed') return;

    if (amount !== payment.amountCents || currency !== payment.currency) {
      this.log.error('payment amount does not match the order', { paymentId, amount, currency });
      await this.payments.setStatus(paymentId, 'mismatch');

      return;
    }

    // Money was taken. If the order is gone (the payment failed first, or the customer
    // cancelled while paying), its stock is already back: the customer must be refunded.
    const before =
      payment.status === 'failed' ? 'cancelled' : await this.orders.settle(payment.orderId, true);

    if (before !== 'awaiting_payment') {
      this.log.error('payment succeeded for an order that is no longer open: refund it', {
        paymentId,
        orderId: payment.orderId,
      });
      await this.payments.setStatus(paymentId, 'refund_due');

      return;
    }

    await this.payments.setStatus(paymentId, 'succeeded');
  }
}
