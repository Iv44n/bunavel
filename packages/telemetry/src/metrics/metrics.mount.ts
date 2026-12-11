import { inject } from '@bunavel/core';
import { Mount, type Mountable } from '@bunavel/http';
import { Telemetry } from '../telemetry';
import { PROMETHEUS_CONTENT_TYPE, renderPrometheus } from './prometheus';

/**
 * The Prometheus text endpoint on the app's server (`/metrics` by default). Not observed: a
 * scrape writes no access log line and makes no span or request metric. Disabled (path null)
 * when metrics are off, the endpoint is turned off, or it is served on a port of its own.
 */
@Mount()
export class MetricsMount implements Mountable {
  private readonly telemetry = inject(Telemetry);
  readonly exact = true;
  readonly observe = false;

  get path(): string | null {
    const prometheus = this.telemetry.options.metrics?.prometheus;

    return prometheus && prometheus.port === undefined ? prometheus.path : null;
  }

  async fetch(req: Request): Promise<Response> {
    if (req.method !== 'GET' && req.method !== 'HEAD')
      return new Response('Method Not Allowed', { status: 405, headers: { allow: 'GET, HEAD' } });

    return metricsResponse(this.telemetry);
  }
}

/** The current metrics as a Prometheus scrape answer. */
export async function metricsResponse(telemetry: Telemetry): Promise<Response> {
  const metrics = telemetry.metrics;

  if (!metrics) return new Response('metrics are off', { status: 404 });

  return new Response(renderPrometheus(await metrics.collect()), {
    headers: { 'content-type': PROMETHEUS_CONTENT_TYPE },
  });
}
