import type { TransactionSQL } from 'bun';
import { ConflictException, Injectable, NotFoundException, inject } from 'bunavel';
import { Sql } from 'bunavel/sql';
import { Webhooks } from 'bunavel/webhooks';
import type { CreateOrderDto } from './dto/create-order.dto';
import { toOrder, type Order, type OrderRow } from './interfaces/order.interface';

@Injectable()
export class OrdersService {
  private readonly sql = inject(Sql);
  private readonly webhooks = inject(Webhooks);

  async create(input: CreateOrderDto): Promise<Order> {
    const order: Order = {
      id: `ord_${Bun.randomUUIDv7()}`,
      partnerId: input.partnerId,
      item: input.item,
      status: 'placed',
      paymentId: null,
    };

    await this.sql`
      insert into orders (id, partner_id, item, status)
      values (${order.id}, ${order.partnerId}, ${order.item}, ${order.status})`;

    return order;
  }

  async findOne(id: string): Promise<Order> {
    const [row] = await this.sql<OrderRow[]>`select * from orders where id = ${id}`;

    if (!row) throw new NotFoundException(`Order ${id} not found`);

    return toOrder(row);
  }

  /** The update and the webhook commit together: rolled back, nothing is ever sent. */
  async ship(id: string): Promise<Order> {
    const order = await this.sql.begin(async (tx) => {
      const [row] = await tx<OrderRow[]>`
        update orders set status = 'shipped'
        where id = ${id} and status <> 'shipped'
        returning *`;

      if (!row) {
        const [found] = await tx`select id from orders where id = ${id}`;

        if (!found) throw new NotFoundException(`Order ${id} not found`);

        throw new ConflictException(`Order ${id} has already shipped`);
      }

      const shipped = toOrder(row);

      await this.webhooks.dispatch(tx, {
        type: 'order.shipped',
        tenant: shipped.partnerId,
        data: shipped,
      });

      return shipped;
    });

    this.webhooks.notify(); // deliver now rather than at the next poll

    return order;
  }

  /**
   * Called from the payment webhook, inside its transaction: records the payment and tells the
   * partner, in the same commit as the inbox record that makes the webhook count once.
   */
  async markPaid(tx: TransactionSQL, orderId: string, paymentId: string) {
    const [row] = await tx<OrderRow[]>`
      update orders set status = 'paid', payment_id = ${paymentId}
      where id = ${orderId} and status = 'placed'
      returning *`;

    if (!row) return undefined; // unknown or already paid: nothing to do

    const paid = toOrder(row);

    await this.webhooks.dispatch(tx, { type: 'order.paid', tenant: paid.partnerId, data: paid });

    return paid;
  }
}
