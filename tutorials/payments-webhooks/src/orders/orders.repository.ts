import { Injectable } from 'bunavel';
import { InjectDrizzle } from 'bunavel/drizzle';
import { and, eq, lt, sql } from 'drizzle-orm';
import type { Db } from '../database/db';
import { cartItems, orderItems, orders, products, users } from '../database/schema';
import type { OrderStatus, ShippingAddress } from './dto/order.dto';
import type { LockedLine, Order, OrderItem } from './interfaces/order.interface';

export interface NewOrder {
  userId: number;
  subtotalCents: number;
  shippingCents: number;
  totalCents: number;
  currency: string;
  shippingAddress: ShippingAddress;
}

/** What `findOne()` and `findMany()` load with each order: its items, by product. */
const withItems = {
  items: {
    columns: { productId: true, name: true, unitPriceCents: true, quantity: true },
    orderBy: orderItems.productId,
  },
} as const;

/**
 * No method takes a transaction: inside a @Transactional() service method, the injected
 * database is that transaction, so the service decides what runs together.
 */
@Injectable()
export class OrdersRepository {
  @InjectDrizzle() private readonly db!: Db;

  /**
   * Locks the customer's row, the same lock cart changes take: one checkout per customer at a
   * time, and no cart change in the middle of it.
   */
  async lockCustomer(userId: number): Promise<void> {
    await this.db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.id, userId))
      .for('no key update');
  }

  /**
   * The cart joined with its products, with the product rows locked (`for update of
   * products`) until the transaction ends: a concurrent checkout of the same product waits
   * here. Rows are locked in product id order, so two checkouts never wait on each other in a
   * cycle.
   */
  async lockCart(userId: number): Promise<LockedLine[]> {
    return this.db
      .select({
        productId: products.id,
        name: products.name,
        priceCents: products.priceCents,
        stock: products.stock,
        active: products.active,
        quantity: cartItems.quantity,
      })
      .from(cartItems)
      .innerJoin(products, eq(products.id, cartItems.productId))
      .where(eq(cartItems.userId, userId))
      .orderBy(products.id)
      .for('update', { of: products });
  }

  async takeStock(productId: number, quantity: number): Promise<void> {
    await this.db
      .update(products)
      .set({ stock: sql`${products.stock} - ${quantity}` })
      .where(eq(products.id, productId));
  }

  /** Puts an order's items back in stock, locking the products in id order first. */
  async restock(orderId: number): Promise<void> {
    await this.db
      .select({ id: products.id })
      .from(products)
      .innerJoin(orderItems, eq(orderItems.productId, products.id))
      .where(eq(orderItems.orderId, orderId))
      .orderBy(products.id)
      .for('update', { of: products });
    await this.db
      .update(products)
      .set({ stock: sql`${products.stock} + ${orderItems.quantity}` })
      .from(orderItems)
      .where(and(eq(orderItems.orderId, orderId), eq(orderItems.productId, products.id)));
  }

  async insert(order: NewOrder, status: OrderStatus, items: OrderItem[]): Promise<number> {
    const [row] = await this.db
      .insert(orders)
      .values({ ...order, status })
      .returning({ id: orders.id });

    await this.db.insert(orderItems).values(items.map((item) => ({ ...item, orderId: row!.id })));

    return row!.id;
  }

  async clearCart(userId: number): Promise<void> {
    await this.db.delete(cartItems).where(eq(cartItems.userId, userId));
  }

  /** Locks one order row until the transaction ends, so status changes happen one at a time. */
  async lock(id: number): Promise<Pick<Order, 'id' | 'userId' | 'status'> | undefined> {
    const [row] = await this.db
      .select({ id: orders.id, userId: orders.userId, status: orders.status })
      .from(orders)
      .where(eq(orders.id, id))
      .for('update');

    return row;
  }

  async markShipped(id: number, carrier: string, trackingNumber: string): Promise<void> {
    await this.db
      .update(orders)
      .set({ status: 'shipped', carrier, trackingNumber, shippedAt: sql`now()` })
      .where(eq(orders.id, id));
  }

  async markCancelled(id: number): Promise<void> {
    await this.db
      .update(orders)
      .set({ status: 'cancelled', cancelledAt: sql`now()` })
      .where(eq(orders.id, id));
  }

  async markPaid(id: number): Promise<void> {
    await this.db
      .update(orders)
      .set({ status: 'paid', paidAt: sql`now()` })
      .where(eq(orders.id, id));
  }

  /**
   * Locks up to `limit` orders that have waited for payment longer than `minutes`.
   * `skip locked` passes over orders another instance, a webhook or a cancel is working on.
   */
  async lockUnpaid(minutes: number, limit: number): Promise<number[]> {
    const rows = await this.db
      .select({ id: orders.id })
      .from(orders)
      .where(
        and(
          eq(orders.status, 'awaiting_payment'),
          lt(orders.createdAt, sql`now() - make_interval(mins => ${minutes})`),
        ),
      )
      .orderBy(orders.id)
      .limit(limit)
      .for('update', { skipLocked: true });

    return rows.map((r) => r.id);
  }

  async findOne(id: number): Promise<Order | undefined> {
    return this.db.query.orders.findFirst({ where: eq(orders.id, id), with: withItems });
  }

  /** Orders, newest first: one user's, or everyone's when `userId` is null. */
  async findMany(userId: number | null, status: OrderStatus | undefined): Promise<Order[]> {
    return this.db.query.orders.findMany({
      where: and(
        userId === null ? undefined : eq(orders.userId, userId),
        status === undefined ? undefined : eq(orders.status, status),
      ),
      with: withItems,
      orderBy: (o, { desc }) => desc(o.id),
      limit: 100,
    });
  }
}
