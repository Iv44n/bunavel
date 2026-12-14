import { Injectable, inject } from 'bunavel';
import { Sql } from 'bunavel/sql';
import type { CartLine } from './interfaces/cart.interface';

@Injectable()
export class CartRepository {
  private readonly sql = inject(Sql);

  lines(userId: number): Promise<CartLine[]> {
    return this.sql<CartLine[]>`
      select p.id as "productId", p.name, p.price_cents as "unitPriceCents", c.quantity,
             p.price_cents * c.quantity as "lineTotalCents"
      from cart_items c join products p on p.id = c.product_id
      where c.user_id = ${userId}
      order by p.id`;
  }

  /**
   * Locks the user's row until the transaction ends, so changes to one cart happen one at a
   * time: two requests can't both see 49 lines and both add a 50th, and a change waits for a
   * checkout of the same cart to finish. `for no key update` doesn't block inserts that only
   * reference the user (sessions, orders).
   */
  async lockCart(db: Sql, userId: number): Promise<number[]> {
    await db`select id from users where id = ${userId} for no key update`;
    const rows = await db<{ productId: number }[]>`
      select product_id as "productId" from cart_items where user_id = ${userId}`;

    return rows.map((r) => r.productId);
  }

  async set(db: Sql, userId: number, productId: number, quantity: number): Promise<void> {
    await db`
      insert into cart_items (user_id, product_id, quantity)
      values (${userId}, ${productId}, ${quantity})
      on conflict (user_id, product_id) do update set quantity = excluded.quantity`;
  }

  async remove(userId: number, productId: number): Promise<void> {
    await this.sql`delete from cart_items where user_id = ${userId} and product_id = ${productId}`;
  }
}
