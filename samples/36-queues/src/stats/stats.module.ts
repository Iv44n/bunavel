import { Module } from 'bunavel';
import { EmailsModule } from '../emails/emails.module';
import { StatsController } from './stats.controller';
import { StatsService } from './stats.service';

@Module({
  imports: [EmailsModule],
  controllers: [StatsController],
  providers: [StatsService],
})
export class StatsModule {}
