import { Module } from 'bunavel';
import { UsersModule } from '../users/users.module';
import { AccountsController } from './accounts.controller';

@Module({
  imports: [UsersModule],
  controllers: [AccountsController],
})
export class AccountsModule {}
