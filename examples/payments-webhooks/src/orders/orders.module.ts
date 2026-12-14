import { Module } from 'bunavel';
import { OrderExpiryTask } from './order-expiry.task';
import { OrdersController } from './orders.controller';
import { OrdersRepository } from './orders.repository';
import { OrdersService } from './orders.service';

@Module({
  controllers: [OrdersController],
  providers: [OrdersRepository, OrdersService, OrderExpiryTask],
  exports: [OrdersService],
})
export class OrdersModule {}
