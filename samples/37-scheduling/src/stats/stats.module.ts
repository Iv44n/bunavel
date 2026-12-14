import { Module } from 'bunavel';
import { SessionsModule } from '../sessions/sessions.module';
import { StatsController } from './stats.controller';
import { StatsService } from './stats.service';

@Module({
  imports: [SessionsModule],
  controllers: [StatsController],
  providers: [StatsService],
})
export class StatsModule {}
