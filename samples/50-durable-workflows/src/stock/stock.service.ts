import { Injectable } from 'bunavel';
import { NonRetryableStepError } from 'bunavel/workflows';
import type { Order } from '../orders/interfaces/order.interface';

export interface Hold {
  orderId: number;
  item: string;
  quantity: number;
}

/** In-memory stock and shipping, standing in for a warehouse API. */
@Injectable()
export class StockService {
  private readonly stock = new Map<string, number>([
    ['widget', 10],
    ['gadget', 3],
  ]);

  available(item: string): number {
    return this.stock.get(item) ?? 0;
  }

  async reserve(order: Order): Promise<Hold> {
    const left = this.available(order.item);

    // Out of stock is final: give up at once instead of retrying.
    if (left < order.quantity) throw new NonRetryableStepError(`not enough ${order.item}s`);

    this.stock.set(order.item, left - order.quantity);

    return { orderId: order.id, item: order.item, quantity: order.quantity };
  }

  async release(hold: Hold): Promise<void> {
    this.stock.set(hold.item, this.available(hold.item) + hold.quantity);
  }

  async ship(hold: Hold): Promise<string> {
    return `TRK-${hold.orderId}-${hold.item.toUpperCase()}`;
  }
}
