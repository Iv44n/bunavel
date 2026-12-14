import { Controller, Post, type Ctx } from 'bunavel';
import { CreatePaymentDto } from './dto/create-payment.dto';

@Controller('payments')
export class PaymentsController {
  @Post('/', { body: CreatePaymentDto })
  create(ctx: Ctx<'/', { body: typeof CreatePaymentDto }>) {
    const { amount, currency, source } = ctx.body;

    // The union narrows on `method`: cardNumber exists only on the card branch.
    const via =
      source.method === 'card'
        ? `card ending ${source.cardNumber.slice(-4)}`
        : `IBAN ${source.iban}`;

    ctx.status(201);

    return { status: 'accepted', summary: `${amount.toFixed(2)} ${currency} via ${via}` };
  }
}
