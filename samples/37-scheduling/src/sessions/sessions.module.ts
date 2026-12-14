import { Module } from 'bunavel';
import { SessionsCleanupService } from './sessions-cleanup.service';
import { SessionsController } from './sessions.controller';
import { SessionsService } from './sessions.service';

@Module({
  controllers: [SessionsController],
  providers: [SessionsService, SessionsCleanupService],
  exports: [SessionsService],
})
export class SessionsModule {}
