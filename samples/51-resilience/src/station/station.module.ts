import { Module } from 'bunavel';
import { StationController } from './station.controller';
import { WeatherStation } from './weather-station';

@Module({
  controllers: [StationController],
  providers: [WeatherStation],
  exports: [WeatherStation],
})
export class StationModule {}
