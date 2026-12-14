import { Module } from 'bunavel';
import { SessionSignals } from './session-signals.service';
import { SessionsService } from './sessions.service';
import { UsersService } from './users.service';

@Module({
  providers: [UsersService, SessionsService, SessionSignals],
  exports: [UsersService, SessionsService, SessionSignals],
})
export class UsersModule {}
