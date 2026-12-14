import { Controller, Post, inject, type Ctx } from 'bunavel';
import { currentUser } from '../accounts/current-user';
import { StartPaymentParams } from './dto/payment-event.dto';
import { PaymentsService } from './payments.service';

@Controller('/orders')
export class PaymentsController {
  private readonly payments = inject(PaymentsService);

  /** Starts paying for an order: answers the provider's checkout URL to send the customer to. */
  @Post('/:id/payment', { params: StartPaymentParams })
  start(ctx: Ctx<'/:id/payment', { params: typeof StartPaymentParams }>) {
    return this.payments.start(currentUser(ctx), ctx.params.id);
  }
}
