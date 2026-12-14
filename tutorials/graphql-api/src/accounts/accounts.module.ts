import { Module } from 'bunavel';
import { UsersModule } from '../users/users.module';
import { AccountsResolver } from './accounts.resolver';

@Module({
  imports: [UsersModule],
  providers: [AccountsResolver],
})
export class AccountsModule {}
