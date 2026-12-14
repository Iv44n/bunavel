import { Injectable, UnprocessableEntityException, inject } from 'bunavel';
import { Transactional } from 'bunavel/drizzle';
import { CURRENCY, sumCents } from '../common/money';
import { ProductsService } from '../products/products.service';
import { CartRepository } from './cart.repository';
import type { Cart } from './interfaces/cart.interface';

const MAX_LINES = 50;

@Injectable()
export class CartService {
  private readonly cart = inject(CartRepository);
  private readonly products = inject(ProductsService);

  /** Prices here are today's; checkout charges the price at the moment it runs. */
  async get(userId: number): Promise<Cart> {
    const items = await this.cart.lines(userId);

    return {
      items,
      subtotalCents: sumCents(items.map((line) => line.lineTotalCents)),
      currency: CURRENCY,
    };
  }

  /** One transaction: every query below runs in it, and the cart stays locked until it ends. */
  @Transactional()
  async setQuantity(userId: number, productId: number, quantity: number): Promise<Cart> {
    // Only active products can go in a cart (404 otherwise). Stock is checked at checkout.
    await this.products.findOne(productId, false);
    const inCart = await this.cart.lockCart(userId);

    if (!inCart.includes(productId) && inCart.length >= MAX_LINES) {
      throw new UnprocessableEntityException(`A cart holds at most ${MAX_LINES} products`);
    }

    await this.cart.set(userId, productId, quantity);

    return this.get(userId);
  }

  async remove(userId: number, productId: number): Promise<Cart> {
    await this.cart.remove(userId, productId);

    return this.get(userId);
  }
}
