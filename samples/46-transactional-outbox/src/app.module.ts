import { Module } from 'bunavel';
import { OutboxModule } from 'bunavel/outbox';
import { SqlModule } from 'bunavel/sql';
import { SchemaService } from './database/schema.service';
import { OrdersModule } from './orders/orders.module';
import { OutboxAdminModule } from './outbox-admin/outbox-admin.module';
import { ReceiptMailer } from './receipts/receipt-mailer.service';
import { receiptPublisher } from './receipts/receipt.publisher';
import { ReceiptsModule } from './receipts/receipts.module';
import { ShippingModule } from './shipping/shipping.module';

@Module({
  imports: [
    // The factory runs at boot, so DATABASE_URL is read when the app starts.
    SqlModule.forRootAsync({
      useFactory: () => ({
        url: process.env.DATABASE_URL ?? 'postgres://bunavel:bunavel@localhost:5432/bunavel',
      }),
    }),
    OutboxModule.forRootAsync({
      imports: [ReceiptsModule],
      inject: [ReceiptMailer],
      useFactory: (mailer: ReceiptMailer) => ({
        // `order.placed` has an @OnOutboxMessage handler, so it stays in the app (`local`);
        // any other topic goes to the only publisher here.
        publishers: { receipts: receiptPublisher(mailer) },
        // Short delays so the sample shows retries in seconds; the defaults are 20 attempts
        // starting at 1s.
        retry: { attempts: 3, backoff: { delay: '300ms', factor: 2, jitter: 'none' } },
        relay: { pollInterval: '200ms' },
      }),
    }),
    OrdersModule,
    ShippingModule,
    ReceiptsModule,
    OutboxAdminModule,
  ],
  providers: [SchemaService],
})
export class AppModule {}
