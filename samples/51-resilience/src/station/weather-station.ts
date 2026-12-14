import { HttpException, Injectable } from 'bunavel';
import type { Forecast } from '../forecast/interfaces/forecast.interface';
import type { FaultsDto } from './dto/faults.dto';

/**
 * What the client throws when the station answers 5xx. Its 502 `status` is a server error, so the
 * resilience stages retry it and count it against the breaker (a 4xx would be neither), and the
 * client gets a 502 if nothing else answers.
 */
export class UpstreamError extends HttpException {
  constructor(readonly upstreamStatus: number) {
    super(502, `Weather station answered ${upstreamStatus}`);
  }
}

/**
 * Stands in for a remote weather API, so the sample runs without one. Faults are injected through
 * `PUT /station/faults`; `calls` counts what actually reached the "network".
 */
@Injectable()
export class WeatherStation {
  calls = 0;
  /** Reads stopped by their attempt's signal (a timeout) before they answered. */
  abortedReads = 0;
  private faults: FaultsDto = { failNext: 0, latencyMs: 0, down: false };

  configure(faults: FaultsDto): FaultsDto {
    this.faults = { ...faults };

    return this.faults;
  }

  async read(city: string, signal?: AbortSignal): Promise<Forecast> {
    this.calls++;

    if (this.faults.latencyMs > 0) {
      try {
        await sleep(this.faults.latencyMs, signal);
      } catch (error) {
        this.abortedReads++;
        throw error;
      }
    }

    if (this.faults.down) throw new UpstreamError(503);

    if (this.faults.failNext > 0) {
      this.faults.failNext--;
      throw new UpstreamError(503);
    }

    return { city, tempC: 10 + (city.length % 15), sky: 'clear', at: new Date().toISOString() };
  }
}

/** A sleep that stops early when the attempt's signal aborts, as `fetch` would. */
function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(signal.reason);

  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };

    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);

    signal?.addEventListener('abort', onAbort, { once: true });
  });
}
