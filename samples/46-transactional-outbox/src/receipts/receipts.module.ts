import { Module } from 'bunavel';
import { ReceiptMailer } from './receipt-mailer.service';
import { ReceiptsController } from './receipts.controller';

@Module({
  controllers: [ReceiptsController],
  providers: [ReceiptMailer],
  exports: [ReceiptMailer],
})
export class ReceiptsModule {}
