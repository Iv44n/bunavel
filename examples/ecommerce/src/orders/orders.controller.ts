import { Controller, Get, Post, inject, type Ctx } from 'bunavel';
import { Roles } from 'bunavel/auth';
import { currentUser } from '../accounts/current-user';
import { CheckoutDto, ListOrdersQuery, OrderIdParams, ShipOrderDto } from './dto/order.dto';
import { OrdersService } from './orders.service';

@Controller('/orders')
export class OrdersController {
  private readonly orders = inject(OrdersService);

  @Post('/checkout', { body: CheckoutDto })
  checkout(ctx: Ctx<'/checkout', { body: typeof CheckoutDto }>) {
    ctx.status(201);

    return this.orders.checkout(currentUser(ctx), ctx.body.shippingAddress);
  }

  @Get('/', { query: ListOrdersQuery })
  findAll(ctx: Ctx<'/', { query: typeof ListOrdersQuery }>) {
    return this.orders.findAll(currentUser(ctx), ctx.query.status);
  }

  @Get('/:id', { params: OrderIdParams })
  findOne(ctx: Ctx<'/:id', { params: typeof OrderIdParams }>) {
    return this.orders.findOne(currentUser(ctx), ctx.params.id);
  }

  @Post('/:id/cancel', { params: OrderIdParams })
  cancel(ctx: Ctx<'/:id/cancel', { params: typeof OrderIdParams }>) {
    return this.orders.cancel(currentUser(ctx), ctx.params.id);
  }

  @Post('/:id/ship', { params: OrderIdParams, body: ShipOrderDto })
  @Roles('staff')
  ship(ctx: Ctx<'/:id/ship', { params: typeof OrderIdParams; body: typeof ShipOrderDto }>) {
    return this.orders.ship(ctx.params.id, ctx.body.carrier, ctx.body.trackingNumber);
  }
}
