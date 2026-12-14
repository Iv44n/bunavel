import { Module } from 'bunavel';
import { PaymentsController } from './payments.controller';

@Module({
  controllers: [PaymentsController],
})
export class PaymentsModule {}
