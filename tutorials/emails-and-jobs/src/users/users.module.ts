import { Module } from 'bunavel';
import { UnsubscribeLinks } from './unsubscribe-links';
import { UnsubscribeController } from './unsubscribe.controller';
import { UsersController } from './users.controller';
import { UsersRepository } from './users.repository';
import { UsersService } from './users.service';

@Module({
  controllers: [UsersController, UnsubscribeController],
  providers: [UsersRepository, UnsubscribeLinks, UsersService],
  exports: [UsersRepository, UnsubscribeLinks],
})
export class UsersModule {}
