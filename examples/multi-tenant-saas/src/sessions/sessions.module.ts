import { Module } from 'bunavel';
import { SessionsService } from './sessions.service';

@Module({ providers: [SessionsService], exports: [SessionsService] })
export class SessionsModule {}
