import { Controller, Get, Post, inject, type Ctx } from 'bunavel';
import { OrderIdParams, PlaceOrderDto } from './dto/place-order.dto';
import { OrdersService } from './orders.service';

@Controller('/orders')
export class OrdersController {
  private readonly orders = inject(OrdersService);

  @Post('/', { body: PlaceOrderDto })
  place(ctx: Ctx<'/', { body: typeof PlaceOrderDto }>) {
    ctx.status(201);

    return this.orders.place(ctx.body);
  }

  @Get('/:id', { params: OrderIdParams })
  findOne(ctx: Ctx<'/:id', { params: typeof OrderIdParams }>) {
    return this.orders.findOne(ctx.params.id);
  }
}
