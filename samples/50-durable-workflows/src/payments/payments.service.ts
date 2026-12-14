import { Injectable } from 'bunavel';
import type { Order } from '../orders/interfaces/order.interface';

export interface Charge {
  id: string;
  orderId: number;
  amount: number;
}

/** The provider refused the card: retrying won't help. */
export class CardDeclinedError extends Error {
  override name = 'CardDeclinedError';
}

/**
 * A stand-in for a payment provider. Like a real one, it deduplicates by idempotency key: the
 * workflow passes the same key on every attempt and replay, so the customer is charged once.
 */
@Injectable()
export class PaymentsService {
  readonly charges = new Map<string, Charge>();
  readonly refunds = new Set<string>();
  private readonly attempts = new Map<string, number>();

  async charge(order: Order, options: { idempotencyKey: string }): Promise<Charge> {
    const existing = this.charges.get(options.idempotencyKey);

    if (existing) return existing;

    const attempt = (this.attempts.get(options.idempotencyKey) ?? 0) + 1;

    this.attempts.set(options.idempotencyKey, attempt);

    if (order.card === 'declined') throw new CardDeclinedError('card declined');

    if (order.card === 'flaky' && attempt === 1) throw new Error('payment provider timed out');

    const charge = {
      id: `ch_${order.id}_${this.charges.size + 1}`,
      orderId: order.id,
      amount: order.amount,
    };

    this.charges.set(options.idempotencyKey, charge);

    return charge;
  }

  async refund(charge: Charge): Promise<void> {
    this.refunds.add(charge.id);
  }
}
