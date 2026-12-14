import { Injectable } from 'bunavel';
import { RmqRecordBuilder, injectClient } from 'bunavel/microservices';
import {
  Patterns,
  rmqConfig,
  type OrderFailed,
  type OrderShipped,
  type PlaceOrder,
  type Quote,
} from '@app/contracts';
import type { Order } from './interfaces/order.interface';
import { QUOTES, SHIPMENTS } from './orders.constants';

@Injectable()
export class OrdersService {
  private readonly quotes = injectClient(QUOTES);
  private readonly shipments = injectClient(SHIPMENTS);
  private readonly orders = new Map<string, Order>();

  /**
   * Asks fulfillment for a quote (request/reply), records the order, then hands it over as an
   * event. The event is persistent: it waits in the queue if the worker is down.
   */
  async place(customerId: string, input: PlaceOrder): Promise<Order> {
    const quote = await this.quote(input);
    const order: Order = {
      id: crypto.randomUUID(),
      customerId,
      ...input,
      quote,
      status: 'placed',
      trackingNumber: null,
      failureReason: null,
      createdAt: new Date().toISOString(),
    };

    this.orders.set(order.id, order);

    try {
      await this.shipments.emit(Patterns.orderPlaced, {
        orderId: order.id,
        customerEmail: order.customerEmail,
        items: order.items,
      });
    } catch (error) {
      this.orders.delete(order.id); // the broker never got it: don't keep an order nobody ships

      throw error;
    }

    return order;
  }

  /** The customer's own orders: one customer never sees another's. */
  findAll(customerId: string): Order[] {
    return [...this.orders.values()].filter((order) => order.customerId === customerId);
  }

  findOne(customerId: string, id: string): Order | undefined {
    const order = this.orders.get(id);

    return order?.customerId === customerId ? order : undefined;
  }

  /** Status events can arrive twice (delivery is at least once): applying one again is a no-op. */
  markShipped({ orderId, trackingNumber }: OrderShipped): void {
    const order = this.orders.get(orderId);

    if (order?.status === 'placed') Object.assign(order, { status: 'shipped', trackingNumber });
  }

  markFailed({ orderId, reason }: OrderFailed): void {
    const order = this.orders.get(orderId);

    if (order?.status === 'placed')
      Object.assign(order, { status: 'failed', failureReason: reason });
  }

  /**
   * The request carries an AMQP `expiration` equal to the client's timeout, so if no worker
   * takes it in time, the broker drops it instead of a returning worker answering no one.
   */
  private async quote({ items }: PlaceOrder): Promise<Quote> {
    const record = new RmqRecordBuilder({ items })
      .setOptions({ expiration: String(rmqConfig().requestTimeout) })
      .build();

    return await this.quotes.send<Quote>(Patterns.quote, record);
  }
}
