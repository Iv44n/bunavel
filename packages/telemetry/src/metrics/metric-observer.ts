import type { CallEnd, CallObserver, CallOp, ObservedCall } from '@bunavel/core/internal';
import { errorType as errorTypeOf } from '../errors/exception-attributes';
import type { HistogramValue } from '../interfaces/metric-data.interface';
import { ABANDONED_ATTRIBUTE } from '../gen-ai/gen-ai.constants';
import { GenAiMetrics } from './gen-ai-metrics';
import type { Histogram, Series, UpDownCounter } from './instruments';
import type { Metrics } from './metrics';

const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

/** The `error.type` of a failed call: the error's name, or the HTTP status. */
function errorType(call: ObservedCall, result: CallEnd): string | undefined {
  const error = result.error ?? call.error;

  if (error !== undefined) return errorTypeOf(error);

  if (result.status !== undefined && result.status >= 500) return String(result.status);

  return result.failed ? '_OTHER' : undefined;
}

/**
 * Metrics for every observed call, with OpenTelemetry's semantic names: request durations
 * and in-flight requests for HTTP, durations and outcome for microservice messages (both
 * sides), queue jobs, scheduled runs, CQRS handlers and fetch() calls.
 */
export class MetricObserver implements CallObserver {
  private readonly httpDuration: Histogram;
  private readonly httpActive: UpDownCounter;
  private readonly clientDuration: Histogram;
  private readonly processDuration: Histogram;
  private readonly sendDuration: Histogram;
  private readonly internalDuration: Histogram;
  private readonly genAi: GenAiMetrics;

  constructor(
    metrics: Metrics,
    private readonly ops: ReadonlySet<CallOp>,
  ) {
    this.httpDuration = metrics.histogram('http.server.request.duration', {
      unit: 's',
      description: 'Duration of HTTP server requests.',
    });
    this.httpActive = metrics.upDownCounter('http.server.active_requests', {
      unit: '{request}',
      description: 'Number of active HTTP server requests.',
    });
    this.clientDuration = metrics.histogram('http.client.request.duration', {
      unit: 's',
      description: 'Duration of HTTP client requests.',
    });
    this.processDuration = metrics.histogram('messaging.process.duration', {
      unit: 's',
      description: 'Duration of processing a message or job.',
    });
    this.sendDuration = metrics.histogram('messaging.client.operation.duration', {
      unit: 's',
      description: 'Duration of sending a message, a request until its reply.',
    });
    this.internalDuration = metrics.histogram('bunavel.handler.duration', {
      unit: 's',
      description: 'Duration of scheduled runs and CQRS handlers.',
    });
    this.genAi = new GenAiMetrics(metrics);
  }

  /** In-flight series by method and scheme, bound once each. */
  private readonly active = new Map<string, Series<{ n: number }>>();
  /** Duration series by route, method and status (successful requests), bound once each. */
  private readonly durations = new Map<string, Map<string, Map<number, Series<HistogramValue>>>>();

  private activeSeries(call: ObservedCall): Series<{ n: number }> {
    const method = str(call.attributes['http.request.method']) ?? '';
    const scheme = str(call.attributes['url.scheme']) ?? 'http';
    const key = scheme === 'http' ? method : `${method} ${scheme}`;
    let s = this.active.get(key);

    if (!s)
      this.active.set(
        key,
        (s = this.httpActive.bind({ 'http.request.method': method, 'url.scheme': scheme })),
      );

    return s;
  }

  /** The duration series of a request that didn't fail: three map lookups, no key string. */
  private durationSeries(call: ObservedCall, status: number): Series<HistogramValue> {
    const a = call.attributes;
    const route = str(a['http.route']) ?? '';
    const method = str(a['http.request.method']) ?? '';
    let byMethod = this.durations.get(route);

    if (!byMethod) this.durations.set(route, (byMethod = new Map()));

    let byStatus = byMethod.get(method);

    if (!byStatus) byMethod.set(method, (byStatus = new Map()));

    let s = byStatus.get(status);

    if (!s)
      byStatus.set(
        status,
        (s = this.httpDuration.bind({
          'http.request.method': method,
          'http.route': str(a['http.route']),
          'http.response.status_code': status,
          'url.scheme': str(a['url.scheme']),
        })),
      );

    return s;
  }

  start(call: ObservedCall): void {
    if (call.op === 'http' && call.kind === 'server' && this.ops.has('http'))
      this.httpActive.addTo(this.activeSeries(call), 1);
  }

  end(call: ObservedCall, result: CallEnd): void {
    if (!this.ops.has(call.op)) return;

    const seconds = call.durationNs / 1e9;
    const a = call.attributes;
    const err = errorType(call, result);

    switch (call.op) {
      case 'http':
        this.httpActive.addTo(this.activeSeries(call), -1);

        if (err === undefined && result.status !== undefined)
          this.httpDuration.recordTo(this.durationSeries(call, result.status), seconds);
        else
          this.httpDuration.record(seconds, {
            'http.request.method': str(a['http.request.method']),
            'http.route': str(a['http.route']),
            'http.response.status_code': result.status,
            'url.scheme': str(a['url.scheme']),
            'error.type': err,
          });

        return;

      case 'fetch': {
        const fetchError =
          err ??
          (result.status !== undefined && result.status >= 400 ? String(result.status) : undefined);
        const llm = a['gen_ai.operation.name'] !== undefined;
        // The HTTP call itself succeeded when an LLM call failed only by a provider error inside
        // a 2xx response (a stream's `error` event): that error goes on the GenAI metrics only.
        const httpError =
          llm && result.error === undefined && call.error === undefined && !(result.status! >= 400)
            ? undefined
            : fetchError;

        // A response dropped unread ended at garbage collection: no meaningful duration.
        const abandoned = a[ABANDONED_ATTRIBUTE] === true;

        if (!abandoned)
          this.clientDuration.record(seconds, {
            'http.request.method': str(a['http.request.method']),
            'server.address': str(a['server.address']),
            'server.port': typeof a['server.port'] === 'number' ? a['server.port'] : undefined,
            'http.response.status_code': result.status,
            'error.type': httpError,
          });

        // An LLM call (see GenAiCall): its error is the one the provider named, if any.
        if (llm)
          this.genAi.record(a, abandoned ? undefined : seconds, str(a['error.type']) ?? fetchError);

        return;
      }

      case 'rpc':
      case 'event':

      case 'job': {
        const attrs = {
          'messaging.system': str(a['messaging.system']),
          'messaging.destination.name': str(a['messaging.destination.name']),
          'messaging.operation.type':
            call.kind === 'client' || call.kind === 'producer' ? 'send' : 'process',
          'bunavel.outcome': err ? 'failed' : 'ok',
          'error.type': err,
        };

        (call.kind === 'client' || call.kind === 'producer'
          ? this.sendDuration
          : this.processDuration
        ).record(seconds, attrs);

        return;
      }

      case 'schedule':
      case 'command':
      case 'query':
      case 'cqrs.event':
        this.internalDuration.record(seconds, {
          'bunavel.handler.kind': call.op,
          'bunavel.handler.name': call.name,
          'bunavel.outcome': err ? 'failed' : 'ok',
          'error.type': err,
        });
    }
  }
}
