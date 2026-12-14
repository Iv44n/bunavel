import { expect, test } from 'bun:test';
import { CircuitOpenError, ResilienceModule, ResilienceService } from 'bunavel/resilience';
import { Test } from 'bunavel/testing';
import { ForecastClient, STATION_BREAKER } from '../src/forecast/forecast.client';
import { StationModule } from '../src/station/station.module';
import { UpstreamError, WeatherStation } from '../src/station/weather-station';

/** A station that fails every call, so the client's policies can be tested on their own. */
class BrokenStation extends WeatherStation {
  override async read(): Promise<never> {
    this.calls++;
    throw new UpstreamError(500);
  }
}

test('the client retries, then gives up with the upstream error', async () => {
  const station = new BrokenStation();
  const moduleRef = await Test.createTestingModule({
    imports: [ResilienceModule.forRoot({ logger: false }), StationModule],
    providers: [ForecastClient],
  })
    .overrideProvider(WeatherStation)
    .useValue(station)
    .compile();
  const client = moduleRef.get(ForecastClient);

  await expect(client.forecast('lima')).rejects.toBeInstanceOf(UpstreamError);
  expect(station.calls).toBe(3);
  await moduleRef.close();
});

test('a tripped breaker fails fast without calling the station', async () => {
  const station = new BrokenStation();
  const moduleRef = await Test.createTestingModule({
    imports: [ResilienceModule.forRoot({ logger: false }), StationModule],
    providers: [ForecastClient],
  })
    .overrideProvider(WeatherStation)
    .useValue(station)
    .compile();
  const client = moduleRef.get(ForecastClient);

  // Calls once first, so the breaker exists, then opens it by hand.
  await client.forecast('quito').catch(() => undefined);
  await moduleRef.get(ResilienceService).circuitBreaker(STATION_BREAKER)?.trip();
  station.calls = 0;

  await expect(client.forecast('quito')).rejects.toBeInstanceOf(CircuitOpenError);
  expect(station.calls).toBe(0);
  await moduleRef.close();
});
