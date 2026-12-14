import { Module } from 'bunavel';
import { PaymentsModule } from '../payments/payments.module';
import { StockModule } from '../stock/stock.module';
import { FulfilOrder } from './fulfil-order.workflow';
import { OrdersController } from './orders.controller';
import { OrdersService } from './orders.service';

/** `FulfilOrder` is an ordinary provider: WorkflowsModule finds `@Workflow` classes at boot. */
@Module({
  imports: [PaymentsModule, StockModule],
  controllers: [OrdersController],
  providers: [OrdersService, FulfilOrder],
})
export class OrdersModule {}
