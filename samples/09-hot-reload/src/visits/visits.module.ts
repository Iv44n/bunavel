import { Module } from 'bunavel';
import { TickerService } from './ticker.service';
import { VisitsController } from './visits.controller';
import { VisitsService } from './visits.service';

@Module({
  controllers: [VisitsController],
  providers: [VisitsService, TickerService],
  exports: [VisitsService, TickerService],
})
export class VisitsModule {}
