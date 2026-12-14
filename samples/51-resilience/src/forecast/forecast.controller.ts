import { Controller, Get, inject, type Ctx } from 'bunavel';
import { Fallback } from 'bunavel/resilience';
import { z } from 'zod';
import { ForecastCache } from './forecast.cache';
import { ForecastClient } from './forecast.client';

const CityParams = z.object({ city: z.string().trim().toLowerCase().min(1).max(40) });

type CityCtx = Ctx<'/:city', { params: typeof CityParams }>;

@Controller('/forecast')
export class ForecastController {
  private readonly client = inject(ForecastClient);
  private readonly cache = inject(ForecastCache);

  @Get('/:city', { params: CityParams })
  @Fallback('lastKnown')
  async forecast(ctx: CityCtx) {
    const forecast = await this.client.forecast(ctx.params.city);

    this.cache.set(forecast);

    return { ...forecast, stale: false };
  }

  /** Called as `(error, ...the handler's arguments)` once the client has given up. */
  lastKnown(error: unknown, ctx: CityCtx) {
    const cached = this.cache.get(ctx.params.city);

    // Nothing to fall back on: the original error is answered (503, 504 for a timeout...).
    if (!cached) throw error;

    return { ...cached, stale: true };
  }
}
