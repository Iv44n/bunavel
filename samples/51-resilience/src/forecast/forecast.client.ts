import { Injectable, inject } from 'bunavel';
import { CircuitBreaker, Retry, Timeout, currentAttempt } from 'bunavel/resilience';
import { WeatherStation } from '../station/weather-station';
import type { Forecast } from './interfaces/forecast.interface';

export const STATION_BREAKER = 'weather-station';

/**
 * The only place that talks to the station. The stages always run retry → breaker → timeout
 * (outermost first), so every attempt is timed and recorded on its own, and an open breaker stops
 * the retries at once.
 */
@Injectable()
export class ForecastClient {
  private readonly station = inject(WeatherStation);

  @Retry({ attempts: 3, backoff: { delay: 50 } })
  @CircuitBreaker({
    name: STATION_BREAKER,
    minimumCalls: 4,
    slidingWindow: { type: 'count', size: 10 },
    openDuration: '10s',
  })
  @Timeout('250ms')
  async forecast(city: string): Promise<Forecast> {
    // The attempt's own signal, read before any await: it aborts when this attempt times out (or
    // the request is cancelled), and the station stops working on it.
    const { signal } = currentAttempt();

    return this.station.read(city, signal);
  }
}
