import { Injectable, inject } from 'bunavel';
import { InjectLogger, type Logger } from 'bunavel/logger';
import { Cron } from 'bunavel/schedule';
import { OrdersService } from './orders.service';

/** How long an order holds its stock while the customer pays. */
export const PAYMENT_WINDOW_MINUTES = 30;

@Injectable()
export class OrderExpiryTask {
  @InjectLogger() private readonly log!: Logger;
  private readonly orders = inject(OrdersService);

  /**
   * Every minute, cancels orders that weren't paid in time, so their stock is for sale again.
   * A payment that succeeds after that is flagged `refund_due` by the webhook.
   */
  @Cron('* * * * *', { name: 'order-expiry' })
  async expire() {
    const count = await this.orders.expireUnpaid(PAYMENT_WINDOW_MINUTES);

    if (count > 0) this.log.info('cancelled unpaid orders', { count });
  }
}
