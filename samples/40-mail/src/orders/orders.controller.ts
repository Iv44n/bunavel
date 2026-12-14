import { Controller, Post, inject, type Ctx } from 'bunavel';
import { CreateOrderDto } from './dto/order.dto';
import { OrdersService } from './orders.service';

@Controller('/orders')
export class OrdersController {
  private readonly orders = inject(OrdersService);

  @Post('/', { body: CreateOrderDto })
  create(ctx: Ctx<'/', { body: typeof CreateOrderDto }>) {
    ctx.status(201);

    return this.orders.create(ctx.body);
  }
}
