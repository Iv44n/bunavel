import { Controller, Get, Post, Put, inject, type Ctx } from 'bunavel';
import { ResilienceService } from 'bunavel/resilience';
import { STATION_BREAKER } from '../forecast/forecast.client';
import { FaultsSchema } from './dto/faults.dto';
import { WeatherStation } from './weather-station';

/** Knobs for the demo: break the fake upstream, and look at (or reset) its circuit breaker. */
@Controller('/station')
export class StationController {
  private readonly station = inject(WeatherStation);
  private readonly resilience = inject(ResilienceService);

  @Put('/faults', { body: FaultsSchema })
  faults(ctx: Ctx<'/faults', { body: typeof FaultsSchema }>) {
    return this.station.configure(ctx.body);
  }

  @Get('/breaker')
  async breaker() {
    const stats = await this.resilience.circuitBreaker(STATION_BREAKER)?.stats();

    return {
      state: stats?.state ?? 'closed',
      calls: stats?.calls ?? 0,
      failures: stats?.failures ?? 0,
      retryAfterMs: stats?.retryAfterMs ?? 0,
      upstreamCalls: this.station.calls,
      abortedReads: this.station.abortedReads,
    };
  }

  @Post('/breaker/reset')
  async reset(ctx: Ctx) {
    await this.resilience.circuitBreaker(STATION_BREAKER)?.reset();
    ctx.status(204);
  }
}
