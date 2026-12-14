import { Module, type DynamicModule } from 'bunavel';
import type { OrdersOptions } from './interfaces/orders-options.interface';
import { ORDERS_OPTIONS } from './orders.constants';
import { OrdersController } from './orders.controller';
import { OrdersService } from './orders.service';

@Module({})
export class OrdersModule {
  static forRoot(options: OrdersOptions): DynamicModule {
    return {
      module: OrdersModule,
      controllers: [OrdersController],
      providers: [{ provide: ORDERS_OPTIONS, useValue: options }, OrdersService],
    };
  }
}
