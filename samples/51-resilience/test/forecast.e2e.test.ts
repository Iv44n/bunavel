import { afterEach, beforeEach, expect, test } from 'bun:test';
import { Test, type TestingModule, request } from 'bunavel/testing';
import { AppModule } from '../src/app.module';
import type { Forecast } from '../src/forecast/interfaces/forecast.interface';

type ForecastBody = Forecast & { stale: boolean };

interface BreakerBody {
  state: string;
  calls: number;
  failures: number;
  retryAfterMs: number;
  upstreamCalls: number;
  abortedReads: number;
}

let app: TestingModule;

const faults = (body: object) => request(app).put('/station/faults').send(body).expect(200);
const breaker = () => request(app).get('/station/breaker').expect(200).json<BreakerBody>();

// A fresh app per test: breaker state lives in the app, so tests don't share it.
beforeEach(async () => {
  app = await Test.createTestingModule(AppModule).compile();
});

afterEach(async () => {
  await app.close();
});

test('a healthy station answers live data in one call', async () => {
  const body = await request(app).get('/forecast/Lagos').expect(200).json<ForecastBody>();

  expect(body).toMatchObject({ city: 'lagos', sky: 'clear', stale: false });
  expect((await breaker()).upstreamCalls).toBe(1);
});

test('@Retry rides out two failures in a row', async () => {
  await faults({ failNext: 2 });

  const body = await request(app).get('/forecast/oslo').expect(200).json<ForecastBody>();

  expect(body.stale).toBe(false);
  expect(await breaker()).toMatchObject({ upstreamCalls: 3, calls: 3, failures: 2 });
});

test('@Timeout gives up on a slow station: 504, with every attempt aborted', async () => {
  await faults({ latencyMs: 1000 });

  const res = await request(app).get('/forecast/paris').expect(504).json();

  expect(res).toEqual({ statusCode: 504, message: 'Gateway Timeout', code: 'TIMEOUT' });
  // Each timed-out attempt's signal stopped the station's work on it.
  expect(await breaker()).toMatchObject({ upstreamCalls: 3, abortedReads: 3 });
});

test('@Fallback serves the last known forecast when the station is down', async () => {
  const live = await request(app).get('/forecast/rome').expect(200).json<ForecastBody>();

  await faults({ down: true });

  const cached = await request(app).get('/forecast/rome').expect(200).json<ForecastBody>();

  expect(cached).toEqual({ ...live, stale: true });
});

test('@CircuitBreaker opens after repeated failures and stops calling the station', async () => {
  await faults({ down: true });

  // Three failed attempts: the station's own error comes back.
  expect(await request(app).get('/forecast/berlin').expect(502).json()).toEqual({
    statusCode: 502,
    message: 'Weather station answered 503',
  });

  // The 4th recorded failure opens the breaker (4 calls, 100 % failed), which stops the retries.

  const second = await request(app).get('/forecast/berlin').expect(503);

  expect(second.body).toEqual({
    statusCode: 503,
    message: 'Service Unavailable',
    code: 'CIRCUIT_OPEN',
  });
  expect(Number(second.headers.get('retry-after'))).toBeGreaterThan(0);

  const opened = await breaker();

  expect(opened.state).toBe('open');

  // An open breaker answers at once: the station sees no more calls.
  await request(app).get('/forecast/berlin').expect(503);
  expect((await breaker()).upstreamCalls).toBe(opened.upstreamCalls);

  // Back up and reset: calls flow again.
  await faults({ down: false });
  await request(app).post('/station/breaker/reset').expect(204);
  await request(app).get('/forecast/berlin').expect(200);
  expect((await breaker()).state).toBe('closed');
});

test('rejects a bad fault config before it reaches the station', async () => {
  await request(app).put('/station/faults').send({ failNext: -1 }).expect(400);
});
