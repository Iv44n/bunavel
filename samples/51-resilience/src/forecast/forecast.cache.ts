import { Injectable } from 'bunavel';
import type { Forecast } from './interfaces/forecast.interface';

/** The last forecast seen per city, served when the station can't answer. */
@Injectable()
export class ForecastCache {
  private readonly byCity = new Map<string, Forecast>();

  get(city: string): Forecast | undefined {
    return this.byCity.get(city);
  }

  set(forecast: Forecast): void {
    this.byCity.set(forecast.city, forecast);
  }
}
