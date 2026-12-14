import { Injectable } from 'bunavel';
import { InjectDrizzle } from 'bunavel/drizzle';
import { and, eq, sql } from 'drizzle-orm';
import type { Db } from '../database/db';
import { cartItems, products, users } from '../database/schema';
import type { CartLine } from './interfaces/cart.interface';

@Injectable()
export class CartRepository {
  // Inside a @Transactional() method, this is the transaction in progress.
  @InjectDrizzle() private readonly db!: Db;

  async lines(userId: number): Promise<CartLine[]> {
    return this.db
      .select({
        productId: products.id,
        name: products.name,
        unitPriceCents: products.priceCents,
        quantity: cartItems.quantity,
        lineTotalCents: sql<number>`${products.priceCents} * ${cartItems.quantity}`,
      })
      .from(cartItems)
      .innerJoin(products, eq(products.id, cartItems.productId))
      .where(eq(cartItems.userId, userId))
      .orderBy(products.id);
  }

  /**
   * Locks the user's row until the transaction ends, so changes to one cart happen one at a
   * time: two requests can't both see 49 lines and both add a 50th, and a change waits for a
   * checkout of the same cart to finish. `for no key update` doesn't block inserts that only
   * reference the user (sessions, orders).
   */
  async lockCart(userId: number): Promise<number[]> {
    await this.db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.id, userId))
      .for('no key update');
    const rows = await this.db
      .select({ productId: cartItems.productId })
      .from(cartItems)
      .where(eq(cartItems.userId, userId));

    return rows.map((r) => r.productId);
  }

  async set(userId: number, productId: number, quantity: number): Promise<void> {
    await this.db
      .insert(cartItems)
      .values({ userId, productId, quantity })
      .onConflictDoUpdate({
        target: [cartItems.userId, cartItems.productId],
        set: { quantity: sql`excluded.quantity` },
      });
  }

  async remove(userId: number, productId: number): Promise<void> {
    await this.db
      .delete(cartItems)
      .where(and(eq(cartItems.userId, userId), eq(cartItems.productId, productId)));
  }
}
