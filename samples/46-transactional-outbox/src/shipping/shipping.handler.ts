import { Injectable, inject } from 'bunavel';
import { OnOutboxMessage, type OutboxHandlerContext } from 'bunavel/outbox';
import { Sql } from 'bunavel/sql';
import type { OrderPlaced } from '../orders/interfaces/order.interface';

/**
 * Handles `order.placed` in this process. The outbox routes the topic here (the built-in `local`
 * publisher) because a handler has it.
 */
@Injectable()
export class ShippingHandler {
  private readonly sql = inject(Sql);

  @OnOutboxMessage('order.placed', { consumer: 'shipping' })
  createShipment(order: OrderPlaced, ctx: OutboxHandlerContext<OrderPlaced>) {
    // The inbox record commits with these writes, so a redelivered message changes nothing.
    return this.sql.begin((tx) =>
      ctx.processInTransaction(tx, async () => {
        await tx`insert into shipments (order_id) values (${order.orderId})`;
        await tx`update orders set status = 'shipping' where id = ${order.orderId}`;
      }),
    );
  }
}
