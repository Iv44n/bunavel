import { Controller, Delete, Get, Post, type Ctx } from 'bunavel';
import { Session } from 'bunavel/session';
import { z } from 'zod';
import type { AppSession } from '../session.config';

const SkuParams = z.object({ sku: z.string().regex(/^[A-Z0-9-]{1,20}$/) });

/** A cart for anyone, signed in or not, kept in the session. */
@Controller('/cart')
export class CartController {
  // The current request's session; the controller itself stays a singleton.
  @Session() accessor session!: Session<AppSession>;

  @Get('/')
  async show() {
    return { items: (await this.session.get('cart')) ?? [] };
  }

  @Post('/:sku', { params: SkuParams })
  async add(ctx: Ctx<'/:sku', { params: typeof SkuParams }>) {
    const items = [...((await this.session.get('cart')) ?? []), ctx.params.sku];

    await this.session.set('cart', items);

    return { items };
  }

  @Delete('/')
  async clear() {
    await this.session.delete('cart');

    return { items: [] };
  }
}
