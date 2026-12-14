import { Module } from 'bunavel';
import { OrdersModule } from '../orders/orders.module';
import { FakePaymentGateway } from './gateway/fake-payment-gateway';
import { HttpPaymentGateway } from './gateway/http-payment-gateway';
import { PaymentGateway } from './gateway/payment-gateway';
import { PaymentWebhooksController } from './payment-webhooks.controller';
import { PaymentsController } from './payments.controller';
import { paymentsConfig } from './payments.config';
import { PaymentsRepository } from './payments.repository';
import { PaymentsService } from './payments.service';

@Module({
  imports: [OrdersModule],
  controllers: [PaymentsController, PaymentWebhooksController],
  providers: [
    {
      provide: PaymentGateway,
      // The real provider when PAYMENTS_API_URL and PAYMENTS_API_KEY are set; else the fake.
      useFactory: () => {
        const { api } = paymentsConfig();

        return api ? new HttpPaymentGateway(api.url, api.key) : new FakePaymentGateway();
      },
    },
    PaymentsRepository,
    PaymentsService,
  ],
})
export class PaymentsModule {}
