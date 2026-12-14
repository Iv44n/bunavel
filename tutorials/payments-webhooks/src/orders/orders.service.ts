import {
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
  inject,
} from 'bunavel';
import { Transactional } from 'bunavel/drizzle';
import type { User } from '../accounts/interfaces/user.interface';
import { CURRENCY, shippingFor, sumCents } from '../common/money';
import type { OrderStatus, ShippingAddress } from './dto/order.dto';
import type { Order, OrderItem } from './interfaces/order.interface';
import { OrdersRepository } from './orders.repository';

@Injectable()
export class OrdersService {
  private readonly orders = inject(OrdersRepository);

  /**
   * Turns the cart into an order in one transaction. The customer's row is locked first, so a
   * second checkout of the same cart waits and then finds it empty. The product rows stay
   * locked from the stock check to the commit, so two customers can't both buy the last unit:
   * the second checkout waits for the first, then sees the new stock. Any error rolls it all
   * back, stock included.
   */
  @Transactional()
  async checkout(user: User, shippingAddress: ShippingAddress): Promise<Order> {
    await this.orders.lockCustomer(user.id);
    // A new statement, so it reads the cart as it is once the lock is held.
    const lines = await this.orders.lockCart(user.id);

    if (lines.length === 0) throw new UnprocessableEntityException('Your cart is empty');

    for (const line of lines) {
      if (!line.active) throw new ConflictException(`${line.name} is no longer available`);

      if (line.stock < line.quantity) {
        throw new ConflictException(`Only ${line.stock} of ${line.name} left in stock`);
      }

      await this.orders.takeStock(line.productId, line.quantity);
    }

    // Prices are read under the lock: the order charges what the catalog says right now.
    const items: OrderItem[] = lines.map((line) => ({
      productId: line.productId,
      name: line.name,
      unitPriceCents: line.priceCents,
      quantity: line.quantity,
    }));
    const subtotalCents = sumCents(items.map((i) => i.unitPriceCents * i.quantity));
    const shippingCents = shippingFor(subtotalCents);
    const orderId = await this.orders.insert(
      {
        userId: user.id,
        subtotalCents,
        shippingCents,
        totalCents: subtotalCents + shippingCents,
        currency: CURRENCY,
        shippingAddress,
      },
      'awaiting_payment',
      items,
    );

    await this.orders.clearCart(user.id);

    return (await this.orders.findOne(orderId))!;
  }

  /** Staff see every order; customers only their own. */
  findAll(user: User, status: OrderStatus | undefined): Promise<Order[]> {
    return this.orders.findMany(user.role === 'staff' ? null : user.id, status);
  }

  async findOne(user: User, id: number): Promise<Order> {
    const order = await this.orders.findOne(id);

    // Someone else's order is a 404, not a 403: it doesn't reveal that the id exists.
    if (!order || (user.role !== 'staff' && order.userId !== user.id)) {
      throw new NotFoundException(`Order ${id} not found`);
    }

    return order;
  }

  /** A customer cancels their own order, staff any order, until it is paid. Stock goes back. */
  @Transactional()
  async cancel(user: User, id: number): Promise<Order> {
    const order = await this.orders.lock(id);

    if (!order || (user.role !== 'staff' && order.userId !== user.id)) {
      throw new NotFoundException(`Order ${id} not found`);
    }

    if (order.status !== 'awaiting_payment') {
      throw new ConflictException(`Order is already ${order.status}`);
    }

    await this.orders.restock(id);
    await this.orders.markCancelled(id);

    return (await this.orders.findOne(id))!;
  }

  @Transactional()
  async ship(id: number, carrier: string, trackingNumber: string): Promise<Order> {
    const order = await this.orders.lock(id);

    if (!order) throw new NotFoundException(`Order ${id} not found`);

    if (order.status === 'awaiting_payment') throw new ConflictException('Order is not paid yet');

    if (order.status !== 'paid') throw new ConflictException(`Order is already ${order.status}`);

    await this.orders.markShipped(id, carrier, trackingNumber);

    return (await this.orders.findOne(id))!;
  }

  /**
   * Applies a payment's outcome to its order, inside the webhook's transaction (it joins the
   * caller's). Only an order still awaiting payment changes: it becomes paid, or is cancelled
   * with its stock put back. Resolves the order's status before the change.
   */
  @Transactional()
  async settle(id: number, paid: boolean): Promise<OrderStatus | undefined> {
    const order = await this.orders.lock(id);

    if (order?.status !== 'awaiting_payment') return order?.status;

    if (paid) {
      await this.orders.markPaid(id);
    } else {
      await this.orders.restock(id);
      await this.orders.markCancelled(id);
    }

    return order.status;
  }

  /**
   * Cancels orders unpaid after `minutes` and puts their stock back, one order per
   * transaction: each takes its order row, then its products in id order, like a cancel, so
   * it can't deadlock with a checkout or a webhook. Resolves how many it cancelled.
   */
  async expireUnpaid(minutes: number, max = 100): Promise<number> {
    let count = 0;

    while (count < max && (await this.expireOne(minutes))) count++;

    return count;
  }

  /**
   * One transaction: locks the oldest expired order nobody else holds, and cancels it.
   * `requiresNew`: even when called inside another transaction, each order commits on its own.
   */
  @Transactional({ propagation: 'requiresNew' })
  private async expireOne(minutes: number): Promise<boolean> {
    const [id] = await this.orders.lockUnpaid(minutes, 1);

    if (id === undefined) return false;

    await this.orders.restock(id);
    await this.orders.markCancelled(id);

    return true;
  }
}
