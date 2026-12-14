import { Module } from 'bunavel';
import { StationModule } from '../station/station.module';
import { ForecastCache } from './forecast.cache';
import { ForecastClient } from './forecast.client';
import { ForecastController } from './forecast.controller';

@Module({
  imports: [StationModule],
  controllers: [ForecastController],
  providers: [ForecastClient, ForecastCache],
})
export class ForecastModule {}
