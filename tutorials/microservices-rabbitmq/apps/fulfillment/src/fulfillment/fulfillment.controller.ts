import { Controller, inject } from 'bunavel';
import { EventPattern, MessagePattern, injectClient, type RmqContext } from 'bunavel/microservices';
import { OrderPlaced, Patterns, QuoteRequest } from '@app/contracts';
import { TransientWarehouseError } from './errors/transient-warehouse.error';
import { ORDER_EVENTS, retryDelayMs } from './fulfillment.constants';
import { WarehouseService } from './warehouse.service';

/**
 * The fulfillment worker. Its queues are consumed with `noAck: false`, so every handler settles
 * its message: `ack()` when done, `nack({ requeue: true })` to try again, `nack()` to reject it
 * (on the orders queue, that moves it to the dead-letter queue). A message refused by its schema
 * is rejected for you.
 */
@Controller()
export class FulfillmentController {
  private readonly warehouse = inject(WarehouseService);
  private readonly orderEvents = injectClient(ORDER_EVENTS);

  @MessagePattern(Patterns.quote, { schema: QuoteRequest })
  quote({ items }: QuoteRequest, ctx: RmqContext) {
    try {
      return this.warehouse.quote(items);
    } finally {
      ctx.ack();
    }
  }

  @EventPattern(Patterns.orderPlaced, { schema: OrderPlaced })
  async orderPlaced(order: OrderPlaced, ctx: RmqContext) {
    let trackingNumber: string;

    try {
      // Idempotent by order id: a redelivered order that shipped already isn't shipped again.
      trackingNumber = this.warehouse.ship(order);
    } catch (error) {
      // `redelivered` means the broker delivered this message before: after our requeue, or to
      // a worker that died before acking. Either way, this is not the first attempt.
      const firstDelivery = !ctx.getMessage().fields.redelivered;

      if (error instanceof TransientWarehouseError && firstDelivery) {
        await this.retryLater(ctx);

        return;
      }

      // Give up: tell the orders API, then dead-letter the message for someone to look at.
      const reason = error instanceof Error ? error.message : String(error);

      if (await this.report(Patterns.orderFailed, { orderId: order.orderId, reason }, ctx)) {
        ctx.nack();
      }

      return;
    }

    // Ack only once the outcome is on its way.
    if (await this.report(Patterns.orderShipped, { orderId: order.orderId, trackingNumber }, ctx)) {
      ctx.ack();
    }
  }

  /**
   * Tells the orders API how an order went. When the event can't be published (the broker is
   * unreachable, say), the order goes back to the queue to be handled again later: its outcome
   * must not be lost. Returns whether the event went out.
   */
  private async report(pattern: string, event: object, ctx: RmqContext): Promise<boolean> {
    try {
      await this.orderEvents.emit(pattern, event);

      return true;
    } catch (error) {
      console.error(`Could not publish ${pattern}; the order will be handled again`, error);
      await this.retryLater(ctx);

      return false;
    }
  }

  /** Requeues after a pause, so a failure that lasts a moment isn't retried in a tight loop. */
  private async retryLater(ctx: RmqContext): Promise<void> {
    await Bun.sleep(retryDelayMs());
    ctx.nack({ requeue: true });
  }
}
