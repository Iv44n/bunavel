import { Controller, Get, Post, inject, type Ctx } from 'bunavel';
import { z } from 'zod';
import { CreateOrderSchema } from './dto/create-order.dto';
import { OrdersService } from './orders.service';

const IdParams = z.object({ id: z.string().min(1).max(64) });

@Controller('/orders')
export class OrdersController {
  private readonly orders = inject(OrdersService);

  @Post('/', { body: CreateOrderSchema })
  async create(ctx: Ctx<'/', { body: typeof CreateOrderSchema }>) {
    ctx.status(201);

    return this.orders.create(ctx.body);
  }

  @Get('/:id', { params: IdParams })
  findOne(ctx: Ctx<'/:id', { params: typeof IdParams }>) {
    return this.orders.findOne(ctx.params.id);
  }

  /** Ships the order and sends `order.shipped` to the partner's endpoints after commit. */
  @Post('/:id/ship', { params: IdParams })
  ship(ctx: Ctx<'/:id/ship', { params: typeof IdParams }>) {
    return this.orders.ship(ctx.params.id);
  }
}
