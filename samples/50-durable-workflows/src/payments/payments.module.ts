import { Module } from 'bunavel';
import { PaymentsService } from './payments.service';

@Module({ providers: [PaymentsService], exports: [PaymentsService] })
export class PaymentsModule {}
