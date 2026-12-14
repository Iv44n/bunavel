import { Controller, Post, inject, type Ctx } from 'bunavel';
import { Sql } from 'bunavel/sql';
import { VerifyWebhook, Webhooks, incomingWebhook } from 'bunavel/webhooks';
import { OrdersService } from '../orders/orders.service';
import type { PaymentEvent } from './interfaces/payment-event.interface';

@Controller('/webhooks')
export class PaymentWebhooksController {
  private readonly sql = inject(Sql);
  private readonly orders = inject(OrdersService);
  private readonly webhooks = inject(Webhooks);

  /**
   * Runs only for a request signed with the `payments` secret, inside the replay window, whose
   * webhook-id hasn't been processed yet. A copy of a processed one gets an empty 200.
   */
  @Post('/payments')
  @VerifyWebhook('payments')
  async receive(ctx: Ctx) {
    const webhook = incomingWebhook<PaymentEvent>(ctx);
    const { type, data } = webhook.payload;

    if (type !== 'payment.succeeded') return { received: true };

    // The inbox record, the order update and the order.paid webhook commit together.
    await this.sql.begin((tx) =>
      webhook.processInTransaction(tx, (inTx) =>
        this.orders.markPaid(inTx, data.orderId, data.paymentId),
      ),
    );
    this.webhooks.notify();

    return { received: true };
  }
}
