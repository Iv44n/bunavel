import { Module } from 'bunavel';
import { ClientsModule } from 'bunavel/microservices';
import { orderEventsClientOptions } from '@app/contracts';
import { DeadLetterSetup } from './dead-letter.setup';
import { ORDER_EVENTS } from './fulfillment.constants';
import { FulfillmentController } from './fulfillment.controller';
import { WarehouseService } from './warehouse.service';

@Module({
  imports: [
    ClientsModule.registerAsync([{ name: ORDER_EVENTS, useFactory: orderEventsClientOptions }]),
  ],
  controllers: [FulfillmentController],
  providers: [WarehouseService, DeadLetterSetup],
})
export class FulfillmentModule {}
