import { Controller, Get, Put, inject, type Ctx } from 'bunavel';
import { GatewayDto } from './dto/gateway.dto';
import { ReceiptMailer } from './receipt-mailer.service';

@Controller('/receipts')
export class ReceiptsController {
  private readonly mailer = inject(ReceiptMailer);

  /** The receipts the provider accepted. */
  @Get('/')
  list() {
    return this.mailer.list();
  }

  /** Simulates a provider outage (`down`) and its recovery (`up`). */
  @Put('/gateway', { body: GatewayDto })
  setGateway(ctx: Ctx<'/gateway', { body: typeof GatewayDto }>) {
    this.mailer.status = ctx.body.status;

    return { status: this.mailer.status };
  }
}
