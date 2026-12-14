import {
  Controller,
  Get,
  NotFoundException,
  Post,
  UseFilters,
  UseGuards,
  inject,
  type Ctx,
} from 'bunavel';
import { AuthGuard } from 'bunavel/auth';
import { Throttle, ThrottlerGuard } from 'bunavel/throttler';
import { z } from 'zod';
import { PlaceOrder } from '@app/contracts';
import { RpcErrorFilter } from './filters/rpc-error.filter';
import { OrdersService } from './orders.service';

const OrderParams = z.object({ id: z.uuid() });

// AuthGuard first: the throttler counts per signed-in customer.
@Controller('/orders')
@UseGuards(AuthGuard, ThrottlerGuard)
@UseFilters(RpcErrorFilter)
export class OrdersController {
  private readonly orders = inject(OrdersService);

  @Post('/', { body: PlaceOrder })
  @Throttle({ default: { limit: 10 } }) // every order is a broker round trip: 10 a minute
  async place(ctx: Ctx<'/', { body: typeof PlaceOrder }>) {
    ctx.status(201);

    return await this.orders.place(ctx.user!.id, ctx.body);
  }

  @Get('/')
  findAll(ctx: Ctx<'/'>) {
    return this.orders.findAll(ctx.user!.id);
  }

  @Get('/:id', { params: OrderParams })
  findOne(ctx: Ctx<'/:id', { params: typeof OrderParams }>) {
    const order = this.orders.findOne(ctx.user!.id, ctx.params.id);

    if (!order) throw new NotFoundException('Order not found');

    return order;
  }
}
