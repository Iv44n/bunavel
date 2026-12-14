import { ConflictException, Injectable, NotFoundException, inject } from 'bunavel';
import { Outbox } from 'bunavel/outbox';
import { Sql } from 'bunavel/sql';
import type { PlaceOrder } from './dto/place-order.dto';
import type { Order, OrderPlaced, ReceiptRequested } from './interfaces/order.interface';

@Injectable()
export class OrdersService {
  private readonly sql = inject(Sql);
  private readonly outbox = inject(Outbox);

  /**
   * Saves the order and its two messages in one transaction: they commit together, or roll back
   * together. The relay publishes the messages after the commit.
   */
  place(input: PlaceOrder): Promise<Order> {
    const id = Bun.randomUUIDv7();

    return this.sql.begin(async (tx) => {
      const [order] = await tx<Order[]>`
        insert into orders ${tx({ id, ...input })}
        returning id, email, item, quantity, status`;

      await this.outbox.add(tx, [
        {
          topic: 'order.placed',
          key: id,
          payload: {
            orderId: id,
            item: input.item,
            quantity: input.quantity,
          } satisfies OrderPlaced,
        },
        {
          topic: 'receipt.requested',
          payload: { orderId: id, email: input.email } satisfies ReceiptRequested,
        },
      ]);

      // Reserved last: when the stock runs out, the throw rolls back the order and the messages.
      const reserved = await tx`
        update products set stock = stock - ${input.quantity}
        where id = ${input.item} and stock >= ${input.quantity}
        returning stock`;

      if (reserved.length === 0) throw new ConflictException(`Not enough ${input.item} in stock`);

      return order!;
    });
  }

  async findOne(id: string): Promise<Order> {
    const [order] = await this.sql<Order[]>`
      select id, email, item, quantity, status from orders where id = ${id}`;

    if (!order) throw new NotFoundException(`Order ${id} not found`);

    return order;
  }
}
