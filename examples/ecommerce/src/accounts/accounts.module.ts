import { Module } from 'bunavel';
import { AccountsController } from './accounts.controller';
import { AccountsService } from './accounts.service';
import { SessionsRepository } from './sessions.repository';
import { StaffSeeder } from './staff-seeder.service';
import { UsersRepository } from './users.repository';

@Module({
  controllers: [AccountsController],
  providers: [UsersRepository, SessionsRepository, AccountsService, StaffSeeder],
  exports: [AccountsService],
})
export class AccountsModule {}
