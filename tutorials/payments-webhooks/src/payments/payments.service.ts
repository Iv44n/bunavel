import { ConflictException, Injectable, NotFoundException, inject } from 'bunavel';
import { InjectLogger, type Logger } from 'bunavel/logger';
import type { Sql } from 'bunavel/sql';
import type { User } from '../accounts/interfaces/user.interface';
import { OrdersService } from '../orders/orders.service';
import type { PaymentEvent } from './dto/payment-event.dto';
import { PaymentGateway } from './gateway/payment-gateway';
import type { Payment } from './interfaces/payment.interface';
import { PaymentsRepository } from './payments.repository';

@Injectable()
export class PaymentsService {
  @InjectLogger() private readonly log!: Logger;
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

    return (await this.payments.findByOrder(order.id))!;
  }

  /**
   * Applies one verified webhook, inside the transaction that also records its id. Throwing
   * rolls both back and answers an error status, so the provider sends it again later.
   */
  async apply(tx: Sql, webhookId: string, event: PaymentEvent): Promise<void> {
    const { paymentId, amount, currency } = event.data;

    await this.payments.recordEvent(tx, webhookId, event.type, paymentId);
    const payment = await this.payments.lockByProviderId(tx, paymentId);

    // The provider can be faster than our insert after createPayment(): a 404 makes it retry.
    if (!payment) throw new NotFoundException(`Unknown payment ${paymentId}`);

    if (event.type === 'payment.failed') {
      // A failure only counts for a pending payment; a late one changes nothing.
      if (payment.status !== 'pending') return;

      await this.payments.setStatus(tx, paymentId, 'failed');
      await this.orders.settle(tx, payment.orderId, false);

      return;
    }

    // A success that was already applied (or flagged) changes nothing.
    if (payment.status !== 'pending' && payment.status !== 'failed') return;

    if (amount !== payment.amountCents || currency !== payment.currency) {
      this.log.error('payment amount does not match the order', { paymentId, amount, currency });
      await this.payments.setStatus(tx, paymentId, 'mismatch');

      return;
    }

    // Money was taken. If the order is gone (the payment failed first, or the customer
    // cancelled while paying), its stock is already back: the customer must be refunded.
    const before =
      payment.status === 'failed'
        ? 'cancelled'
        : await this.orders.settle(tx, payment.orderId, true);

    if (before !== 'awaiting_payment') {
      this.log.error('payment succeeded for an order that is no longer open: refund it', {
        paymentId,
        orderId: payment.orderId,
      });
      await this.payments.setStatus(tx, paymentId, 'refund_due');

      return;
    }

    await this.payments.setStatus(tx, paymentId, 'succeeded');
  }
}
