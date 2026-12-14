import { Controller, Get, Post, inject, type Ctx } from 'bunavel';
import { Idempotent } from 'bunavel/idempotency';
import { CreatePaymentDto, PaymentIdParams, RefundDto } from './dto/payment.dto';
import { PaymentsService } from './payments.service';

@Controller('/payments')
export class PaymentsController {
  private readonly payments = inject(PaymentsService);

  /**
   * A key is required: a retry with it replays the first response, the same key with another
   * body is a 422, and a duplicate while the first still runs is a 409.
   */
  @Post('/', { body: CreatePaymentDto })
  @Idempotent({ required: true })
  async create(ctx: Ctx<'/', { body: typeof CreatePaymentDto }>) {
    ctx.status(201);

    return this.payments.charge(ctx.body);
  }

  /**
   * The key is optional here, and a duplicate of a refund still running waits for it (up to
   * 2 s) and gets its response, instead of a 409.
   */
  @Post('/:id/refunds', { params: PaymentIdParams, body: RefundDto })
  @Idempotent({ inFlight: { wait: 2000 } })
  async refund(
    ctx: Ctx<'/:id/refunds', { params: typeof PaymentIdParams; body: typeof RefundDto }>,
  ) {
    ctx.status(201);

    return this.payments.refund(ctx.params.id, ctx.body.amount);
  }

  @Get('/')
  findAll() {
    return this.payments.findAll();
  }

  @Get('/:id', { params: PaymentIdParams })
  findOne(ctx: Ctx<'/:id', { params: typeof PaymentIdParams }>) {
    return this.payments.findOne(ctx.params.id);
  }
}
