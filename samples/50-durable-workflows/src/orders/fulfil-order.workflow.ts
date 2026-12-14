import { inject } from 'bunavel';
import { Workflow, type WorkflowContext, type WorkflowRunner } from 'bunavel/workflows';
import { CardDeclinedError, PaymentsService } from '../payments/payments.service';
import { StockService } from '../stock/stock.service';
import type { Order, Receipt } from './interfaces/order.interface';
import { Approval } from './order.signals';

/** How long a reviewer has to approve an order. */
export const REVIEW_WINDOW = '2d';

/** A cancellation window between approval and shipping. */
export const COOL_OFF = '10s';

/**
 * Reserve stock, charge, wait for a reviewer, cool off, ship. Every step is journaled, so after a
 * restart, a sleep or a signal `run()` replays from the top and finished steps return their saved
 * result. When the order fails (declined, rejected, never reviewed) or is cancelled, the
 * compensations of the finished steps run, newest first: refund, then release the stock.
 */
@Workflow('order.fulfil')
export class FulfilOrder implements WorkflowRunner<Order, Receipt> {
  private readonly payments = inject(PaymentsService);
  private readonly stock = inject(StockService);

  async run(ctx: WorkflowContext, order: Order): Promise<Receipt> {
    const hold = await ctx.step('reserve-stock', () => this.stock.reserve(order), {
      compensate: (reserved) => this.stock.release(reserved),
    });

    const charge = await ctx.step(
      'charge',
      ({ idempotencyKey }) => this.payments.charge(order, { idempotencyKey }),
      {
        retry: {
          attempts: 3,
          backoff: { delay: '1s', factor: 2 },
          retryIf: (error) => !(error instanceof CardDeclinedError),
        },
        timeout: '30s',
        compensate: (charged) => this.payments.refund(charged),
      },
    );

    ctx.setStatus({ stage: 'awaiting-approval' });

    const review = await ctx.waitForAny('review', {
      decision: ctx.signalWait(Approval),
      expired: ctx.timer(REVIEW_WINDOW),
    });

    if (review.key === 'expired') ctx.fail('no review in time');

    if (!review.value.approved) ctx.fail('rejected by the reviewer');

    ctx.setStatus({ stage: 'cooling-off' });
    await ctx.sleep('cool-off', COOL_OFF);

    const trackingNumber = await ctx.step('ship', () => this.stock.ship(hold));

    // Shipped goods aren't un-shipped: nothing before this point is compensated any more.
    await ctx.commit('shipped');
    ctx.setStatus({ stage: 'shipped' });

    return { orderId: order.id, chargeId: charge.id, trackingNumber };
  }
}
