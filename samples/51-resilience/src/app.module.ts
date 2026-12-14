import { Module } from 'bunavel';
import { ResilienceModule } from 'bunavel/resilience';
import { ForecastModule } from './forecast/forecast.module';
import { StationModule } from './station/station.module';

@Module({
  imports: [ResilienceModule.forRoot(), StationModule, ForecastModule],
})
export class AppModule {}
