import { Module } from 'bunavel';
import { SessionsService } from './sessions.service';
import { UsersRepository } from './users.repository';
import { UsersService } from './users.service';

@Module({
  providers: [UsersRepository, UsersService, SessionsService],
  exports: [UsersService, SessionsService],
})
export class UsersModule {}
