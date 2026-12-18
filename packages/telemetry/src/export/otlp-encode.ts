import type { MetricData } from '../interfaces/metric-data.interface';
import type { OtlpProtocol } from '../interfaces/otlp-settings.interface';
import type { SpanData } from '../interfaces/span-data.interface';
import { encodeMetricsJson, encodeMetricsProto } from './otlp-metrics';
import type { KeyValue } from './otlp-json';
import { encodeSpansProto } from './otlp-proto';
import { encodeSpansJson } from './otlp-span-json';

/** What one OTLP export carries: a batch of spans or collected metrics. */
export type OtlpPayload =
  | { signal: 'traces'; items: readonly SpanData[] }
  | { signal: 'metrics'; items: readonly MetricData[] };

/**
 * One OTLP/HTTP request body and its content type. `origin` is the epoch offset the items'
 * Bun.nanoseconds() times are relative to (core's originMs() of the thread that recorded them):
 * spans carry their own, metrics take it from here (this thread's by default).
 */
export function encodeOtlp(
  payload: OtlpPayload,
  resource: KeyValue[],
  protocol: OtlpProtocol,
  origin?: number,
): { body: string | Uint8Array<ArrayBuffer>; contentType: string } {
  const proto = protocol === 'http/protobuf';
  const contentType = proto ? 'application/x-protobuf' : 'application/json';

  if (payload.signal === 'traces')
    return {
      body: proto
        ? encodeSpansProto(payload.items, resource)
        : encodeSpansJson(payload.items, resource),
      contentType,
    };

  return {
    body: proto
      ? encodeMetricsProto(payload.items, resource, origin)
      : encodeMetricsJson(payload.items, resource, origin),
    contentType,
  };
}
