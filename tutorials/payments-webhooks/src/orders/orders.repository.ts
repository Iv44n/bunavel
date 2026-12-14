import { Injectable, inject } from 'bunavel';
import { Sql } from 'bunavel/sql';
import type { OrderStatus, ShippingAddress } from './dto/order.dto';
import type { LockedLine, Order, OrderItem } from './interfaces/order.interface';

type OrderRow = Omit<Order, 'items'>;

export interface NewOrder {
  userId: number;
  subtotalCents: number;
  shippingCents: number;
  totalCents: number;
  currency: string;
  shippingAddress: ShippingAddress;
}

/** Every method takes the connection or a transaction (`db`), so the service decides. */
@Injectable()
export class OrdersRepository {
  private readonly sql = inject(Sql);

  /**
   * Locks the customer's row, the same lock cart changes take: one checkout per customer at a
   * time, and no cart change in the middle of it.
   */
  async lockCustomer(db: Sql, userId: number): Promise<void> {
    await db`select id from users where id = ${userId} for no key update`;
  }

  /**
   * The cart joined with its products, with the product rows locked (`for update of p`)
   * until the transaction ends: a concurrent checkout of the same product waits here. Rows
   * are locked in product id order, so two checkouts never wait on each other in a cycle.
   */
  lockCart(db: Sql, userId: number): Promise<LockedLine[]> {
    return db<LockedLine[]>`
      select p.id as "productId", p.name, p.price_cents as "priceCents", p.stock, p.active,
             c.quantity
      from cart_items c join products p on p.id = c.product_id
      where c.user_id = ${userId}
      order by p.id
      for update of p`;
  }

  async takeStock(db: Sql, productId: number, quantity: number): Promise<void> {
    await db`update products set stock = stock - ${quantity} where id = ${productId}`;
  }

  /** Puts an order's items back in stock, locking the products in id order first. */
  async restock(db: Sql, orderId: number): Promise<void> {
    await db`
      select p.id from products p join order_items i on i.product_id = p.id
      where i.order_id = ${orderId} order by p.id for update of p`;
    await db`
      update products p set stock = p.stock + i.quantity
      from order_items i where i.order_id = ${orderId} and p.id = i.product_id`;
  }

  async insert(db: Sql, order: NewOrder, status: OrderStatus, items: OrderItem[]): Promise<number> {
    const [row] = await db<{ id: number }[]>`
      insert into orders (user_id, status, subtotal_cents, shipping_cents, total_cents, currency,
                          shipping_address)
      values (${order.userId}, ${status}, ${order.subtotalCents}, ${order.shippingCents},
              ${order.totalCents}, ${order.currency}, ${order.shippingAddress})
      returning id`;
    const rows = items.map((item) => ({
      order_id: row!.id,
      product_id: item.productId,
      name: item.name,
      unit_price_cents: item.unitPriceCents,
      quantity: item.quantity,
    }));

    await db`insert into order_items ${db(rows)}`;

    return row!.id;
  }

  async clearCart(db: Sql, userId: number): Promise<void> {
    await db`delete from cart_items where user_id = ${userId}`;
  }

  /** Locks one order row until the transaction ends, so status changes happen one at a time. */
  async lock(db: Sql, id: number): Promise<Pick<Order, 'id' | 'userId' | 'status'> | undefined> {
    const [row] = await db<Pick<Order, 'id' | 'userId' | 'status'>[]>`
      select id, user_id as "userId", status from orders where id = ${id} for update`;

    return row;
  }

  async markShipped(db: Sql, id: number, carrier: string, trackingNumber: string): Promise<void> {
    await db`
      update orders set status = 'shipped', carrier = ${carrier},
        tracking_number = ${trackingNumber}, shipped_at = now()
      where id = ${id}`;
  }

  async markPaid(db: Sql, id: number): Promise<void> {
    await db`update orders set status = 'paid', paid_at = now() where id = ${id}`;
  }

  /**
   * Locks up to `limit` orders that have waited for payment longer than `minutes`.
   * `skip locked` passes over orders another instance, a webhook or a cancel is working on.
   */
  async lockUnpaid(db: Sql, minutes: number, limit: number): Promise<number[]> {
    const rows = await db<{ id: number }[]>`
      select id from orders
      where status = 'awaiting_payment' and created_at < now() - make_interval(mins => ${minutes})
      order by id
      limit ${limit}
      for update skip locked`;

    return rows.map((r) => r.id);
  }

  async markCancelled(db: Sql, id: number): Promise<void> {
    await db`update orders set status = 'cancelled', cancelled_at = now() where id = ${id}`;
  }

  async findOne(id: number, db: Sql = this.sql): Promise<Order | undefined> {
    const [row] = await db<OrderRow[]>`${this.selectOrders(db)} where o.id = ${id}`;

    return row && (await this.withItems(db, [row]))[0];
  }

  /** Orders, newest first: one user's, or everyone's when `userId` is null. */
  async findMany(userId: number | null, status: OrderStatus | undefined): Promise<Order[]> {
    const rows = await this.sql<OrderRow[]>`
      ${this.selectOrders(this.sql)}
      where (${userId}::int is null or o.user_id = ${userId})
        and (${status ?? null}::text is null or o.status = ${status ?? null})
      order by o.id desc
      limit 100`;

    return this.withItems(this.sql, rows);
  }

  private selectOrders(db: Sql) {
    return db`
      select o.id, o.user_id as "userId", o.status, o.subtotal_cents as "subtotalCents",
             o.shipping_cents as "shippingCents", o.total_cents as "totalCents", o.currency,
             o.shipping_address as "shippingAddress", o.carrier,
             o.tracking_number as "trackingNumber", o.created_at as "createdAt",
             o.paid_at as "paidAt", o.shipped_at as "shippedAt", o.cancelled_at as "cancelledAt"
      from orders o`;
  }

  private async withItems(db: Sql, rows: OrderRow[]): Promise<Order[]> {
    if (rows.length === 0) return [];

    const items = await db<(OrderItem & { orderId: number })[]>`
      select order_id as "orderId", product_id as "productId", name,
             unit_price_cents as "unitPriceCents", quantity
      from order_items where order_id in ${db(rows.map((r) => r.id))}
      order by product_id`;

    return rows.map((row) => ({
      ...row,
      items: items
        .filter((item) => item.orderId === row.id)
        .map(({ productId, name, unitPriceCents, quantity }) => ({
          productId,
          name,
          unitPriceCents,
          quantity,
        })),
    }));
  }
}
