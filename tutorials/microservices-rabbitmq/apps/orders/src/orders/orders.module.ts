import { Module } from 'bunavel';
import { ClientsModule } from 'bunavel/microservices';
import { ordersClientOptions, quotesClientOptions } from '@app/contracts';
import { OrderEventsController } from './order-events.controller';
import { QUOTES, SHIPMENTS } from './orders.constants';
import { OrdersController } from './orders.controller';
import { OrdersService } from './orders.service';

@Module({
  imports: [
    ClientsModule.registerAsync([
      { name: QUOTES, useFactory: quotesClientOptions },
      { name: SHIPMENTS, useFactory: ordersClientOptions },
    ]),
  ],
  controllers: [OrdersController, OrderEventsController],
  providers: [OrdersService],
})
export class OrdersModule {}
