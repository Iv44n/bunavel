import { Module } from 'bunavel';
import { PaymentsModule } from './payments/payments.module';
import { UsersModule } from './users/users.module';

@Module({
  imports: [UsersModule, PaymentsModule],
})
export class AppModule {}
