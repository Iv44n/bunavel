import { Controller, inject } from 'bunavel';
import { EventPattern, type RmqContext } from 'bunavel/microservices';
import { OrderFailed, OrderShipped, Patterns } from '@app/contracts';
import { OrdersService } from './orders.service';

/** Status events from fulfillment, consumed by the microservice connected in `main.ts`. */
@Controller()
export class OrderEventsController {
  private readonly orders = inject(OrdersService);

  @EventPattern(Patterns.orderShipped, { schema: OrderShipped })
  shipped(event: OrderShipped, ctx: RmqContext) {
    this.orders.markShipped(event);
    ctx.ack();
  }

  @EventPattern(Patterns.orderFailed, { schema: OrderFailed })
  failed(event: OrderFailed, ctx: RmqContext) {
    this.orders.markFailed(event);
    ctx.ack();
  }
}
