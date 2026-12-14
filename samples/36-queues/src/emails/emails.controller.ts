import { Controller, Get, Post, inject, type Ctx } from 'bunavel';
import { JobIdParams, SendReceiptDto, SendWelcomeDto } from './dto/email.dto';
import { EmailsService } from './emails.service';
import { MailerService } from './mailer.service';

@Controller('/emails')
export class EmailsController {
  private readonly emails = inject(EmailsService);
  private readonly mailer = inject(MailerService);

  // 202 Accepted: the worker sends the email in the background.
  @Post('/welcome', { body: SendWelcomeDto })
  welcome(ctx: Ctx<'/welcome', { body: typeof SendWelcomeDto }>) {
    ctx.status(202);

    return this.emails.sendWelcome(ctx.body);
  }

  @Post('/receipt', { body: SendReceiptDto })
  receipt(ctx: Ctx<'/receipt', { body: typeof SendReceiptDto }>) {
    ctx.status(202);

    return this.emails.sendReceipt(ctx.body);
  }

  @Get('/jobs/:id', { params: JobIdParams })
  job(ctx: Ctx<'/jobs/:id', { params: typeof JobIdParams }>) {
    return this.emails.status(ctx.params.id);
  }

  @Get('/sent')
  sent() {
    return this.mailer.sent;
  }
}
