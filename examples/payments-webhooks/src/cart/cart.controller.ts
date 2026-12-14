import { Controller, Delete, Get, Put, inject, type Ctx } from 'bunavel';
import { currentUser } from '../accounts/current-user';
import { CartService } from './cart.service';
import { CartItemParams, SetQuantityDto } from './dto/cart.dto';

/** The signed-in user's own cart: there is no cart id to guess. */
@Controller('/cart')
export class CartController {
  private readonly cart = inject(CartService);

  @Get('/')
  get(ctx: Ctx<'/'>) {
    return this.cart.get(currentUser(ctx).id);
  }

  @Put('/items/:productId', { params: CartItemParams, body: SetQuantityDto })
  set(
    ctx: Ctx<'/items/:productId', { params: typeof CartItemParams; body: typeof SetQuantityDto }>,
  ) {
    return this.cart.setQuantity(currentUser(ctx).id, ctx.params.productId, ctx.body.quantity);
  }

  @Delete('/items/:productId', { params: CartItemParams })
  remove(ctx: Ctx<'/items/:productId', { params: typeof CartItemParams }>) {
    return this.cart.remove(currentUser(ctx).id, ctx.params.productId);
  }
}
