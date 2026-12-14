import { Module } from 'bunavel';
import { ScheduleModule } from 'bunavel/schedule';
import { JobsModule } from './jobs/jobs.module';
import { SessionsModule } from './sessions/sessions.module';
import { StatsModule } from './stats/stats.module';

@Module({
  // Global: @Cron, @Interval and @Timeout work on providers of every module.
  imports: [
    ScheduleModule.forRoot({ shutdownTimeout: 5_000 }),
    SessionsModule,
    StatsModule,
    JobsModule,
  ],
})
export class AppModule {}
