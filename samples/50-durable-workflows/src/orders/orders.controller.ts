import { Controller, Get, Post, inject, type Ctx } from 'bunavel';
import { z } from 'zod';
import { ApprovalSchema, PlaceOrderSchema } from './dto/place-order.dto';
import { OrdersService } from './orders.service';

const IdParams = z.object({ id: z.coerce.number().int().positive() });

@Controller('/orders')
export class OrdersController {
  private readonly orders = inject(OrdersService);

  @Post('/', { body: PlaceOrderSchema })
  async place(ctx: Ctx<'/', { body: typeof PlaceOrderSchema }>) {
    ctx.status(202);

    return await this.orders.place(ctx.body);
  }

  @Get('/:id', { params: IdParams })
  status(ctx: Ctx<'/:id', { params: typeof IdParams }>) {
    return this.orders.status(ctx.params.id);
  }

  @Post('/:id/approval', { params: IdParams, body: ApprovalSchema })
  async review(
    ctx: Ctx<'/:id/approval', { params: typeof IdParams; body: typeof ApprovalSchema }>,
  ) {
    ctx.status(202);

    return await this.orders.review(ctx.params.id, ctx.body.approved);
  }

  @Post('/:id/cancel', { params: IdParams })
  async cancel(ctx: Ctx<'/:id/cancel', { params: typeof IdParams }>) {
    ctx.status(202);

    return await this.orders.cancel(ctx.params.id);
  }
}
