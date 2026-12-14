import { BadRequestException, Controller, Post, inject, type Ctx } from 'bunavel';
import { Public } from 'bunavel/auth';
import { Sql } from 'bunavel/sql';
import { VerifyWebhook, incomingWebhook } from 'bunavel/webhooks';
import { PaymentEvent } from './dto/payment-event.dto';
import { PaymentsService } from './payments.service';

@Controller('/webhooks')
export class PaymentWebhooksController {
  private readonly sql = inject(Sql);
  private readonly payments = inject(PaymentsService);

  /**
   * The provider calls this; there is no user. @Public() lets it past AuthGuard, and
   * @VerifyWebhook() checks the signature, the timestamp and the id before the handler runs.
   */
  @Post('/payments')
  @Public()
  @VerifyWebhook('payments')
  async receive(ctx: Ctx<'/payments'>) {
    const webhook = incomingWebhook(ctx);
    const type = (webhook.payload as { type?: unknown }).type;

    // Event types the app doesn't act on are acknowledged, so the provider stops sending them.
    if (type !== 'payment.succeeded' && type !== 'payment.failed') return null;

    const event = PaymentEvent.safeParse(webhook.payload);

    if (!event.success) throw new BadRequestException('Malformed payment event');

    // Records the webhook id and applies the event in one transaction: exactly once.
    await this.sql.begin((tx) =>
      webhook.processInTransaction(tx, (db) => this.payments.apply(db, webhook.id, event.data)),
    );

    return null;
  }
}
