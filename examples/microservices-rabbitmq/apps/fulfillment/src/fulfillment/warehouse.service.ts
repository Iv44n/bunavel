import { Injectable } from 'bunavel';
import type { OrderItem, OrderPlaced, Quote } from '@app/contracts';
import { TransientWarehouseError } from './errors/transient-warehouse.error';

/**
 * A simulated warehouse. Two kinds of SKU stand in for the failures a real warehouse API has:
 * `flaky-*` items time out on the first attempt and then work, and `broken-*` items always fail.
 *
 * Shipping is idempotent by order id, as a real warehouse API should be given the order id as
 * its idempotency key: delivery is at least once, so the same order can arrive twice.
 */
@Injectable()
export class WarehouseService {
  private readonly attempts = new Map<string, number>();
  private readonly shipped = new Map<string, string>();

  quote(items: OrderItem[]): Quote {
    const units = items.reduce((sum, item) => sum + item.quantity, 0);

    return { shippingCents: 499 + 150 * (units - 1), etaDays: units > 10 ? 5 : 2 };
  }

  /** Packs and ships an order, once; returns its tracking number. */
  ship(order: OrderPlaced): string {
    const done = this.shipped.get(order.orderId);

    if (done) return done;

    const attempt = (this.attempts.get(order.orderId) ?? 0) + 1;

    this.attempts.set(order.orderId, attempt);

    const sku = (prefix: string) => order.items.find((item) => item.sku.startsWith(prefix))?.sku;
    const flaky = sku('flaky-');
    const broken = sku('broken-');

    if (flaky && attempt === 1)
      throw new TransientWarehouseError(`Warehouse timed out on ${flaky}`);

    if (broken) throw new Error(`No such product: ${broken}`);

    const trackingNumber = `TRK-${order.orderId.slice(0, 8).toUpperCase()}`;

    this.shipped.set(order.orderId, trackingNumber);

    return trackingNumber;
  }

  attemptsFor(orderId: string): number {
    return this.attempts.get(orderId) ?? 0;
  }
}
