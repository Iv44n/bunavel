import { BadRequestException, Injectable, NotFoundException } from 'bunavel';
import type { CreatePayment } from './dto/payment.dto';
import type { Payment, Refund } from './interfaces/payment.interface';

/**
 * Charges and refunds through a (simulated) card processor. Nothing here deduplicates: without
 * an idempotency key, every request that reaches it moves money.
 */
@Injectable()
export class PaymentsService {
  /** How long the processor takes to answer, in ms. */
  latencyMs = 200;
  private readonly payments = new Map<string, Payment>();

  async charge(input: CreatePayment): Promise<Payment> {
    await Bun.sleep(this.latencyMs);

    const payment: Payment = {
      id: `pay_${Bun.randomUUIDv7()}`,
      ...input,
      refunded: 0,
      refunds: [],
    };

    this.payments.set(payment.id, payment);

    return payment;
  }

  async refund(id: string, amount: number): Promise<Refund> {
    const payment = this.findOne(id);

    if (payment.refunded + amount > payment.amount)
      throw new BadRequestException(
        `Refund of ${amount} exceeds the ${payment.amount - payment.refunded} left`,
      );

    // Reserved before the processor call, so concurrent refunds can't exceed the payment.
    payment.refunded += amount;

    try {
      await Bun.sleep(this.latencyMs); // the processor call
    } catch (error) {
      // The processor failed: give the reservation back.
      payment.refunded -= amount;

      throw error;
    }

    const refund: Refund = { id: `re_${Bun.randomUUIDv7()}`, amount };

    payment.refunds.push(refund);

    return refund;
  }

  findAll(): Payment[] {
    return [...this.payments.values()];
  }

  findOne(id: string): Payment {
    const payment = this.payments.get(id);

    if (!payment) throw new NotFoundException(`Payment ${id} not found`);

    return payment;
  }
}
