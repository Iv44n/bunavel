import { attributeValue } from '@bunavel/core/internal';
import type { AttributeValue } from '@bunavel/core/internal';
import type { SpanAttributes, SpanData } from '../interfaces/span-data.interface';
import { TELEMETRY_SCOPE } from '../telemetry.constants';
import { type KeyValue, spanFlags, toUnixNano } from './otlp-json';

// Quotes, backslashes and control characters: what JSON strings must escape.
// oxlint-disable-next-line no-control-regex
const NEEDS_ESCAPE = /["\\\u0000-\u001f]/;
const quote = (s: string): string => (NEEDS_ESCAPE.test(s) ? JSON.stringify(s) : `"${s}"`);

function anyValueJson(raw: AttributeValue): string | undefined {
  // Defensive: a value that slipped past setAttribute() (an event's or link's attributes,
  // an exporter fed by hand) is normalised, or left out, never thrown on.
  const v = attributeValue(raw);

  if (v === undefined) return undefined;

  switch (typeof v) {
    case 'string':
      return `{"stringValue":${quote(v)}}`;
    case 'boolean':
      return `{"boolValue":${v}}`;
    case 'number':
      // Past 2^53 a number isn't an exact integer (and 1e21 prints as "1e+21"): a double.
      return Number.isSafeInteger(v)
        ? `{"intValue":"${v}"}`
        : `{"doubleValue":${Number.isFinite(v) ? v : 0}}`;
    default:
      return `{"arrayValue":{"values":[${v.map((s) => `{"stringValue":${quote(s)}}`).join(',')}]}}`;
  }
}

/** Attribute keys, quoted once (they are few and repeat on every span). */
const keys = new Map<string, string>();

function keyJson(key: string): string {
  let q = keys.get(key);

  if (q === undefined) {
    q = `{"key":${quote(key)},"value":`;

    if (keys.size < 10_000) keys.set(key, q);
  }

  return q;
}

/** Attributes as an OTLP JSON KeyValue list, written directly. */
export function attributesJson(attributes: SpanAttributes | undefined): string {
  let out = '';

  if (attributes)
    for (const key in attributes) {
      const value = attributes[key];

      if (value === undefined) continue;

      const json = anyValueJson(value);

      if (json === undefined) continue;

      if (out) out += ',';

      out += `${keyJson(key)}${json}}`;
    }

  return `[${out}]`;
}

function spanJson(s: SpanData): string {
  let out = `{"traceId":"${s.traceId}","spanId":"${s.spanId}"`;

  if (s.parentSpanId) out += `,"parentSpanId":"${s.parentSpanId}"`;

  if (s.traceState) out += `,"traceState":${quote(s.traceState)}`;

  out += `,"name":${quote(s.name)},"kind":${s.kind},"startTimeUnixNano":"${toUnixNano(s.startNs, s.originMs)}","endTimeUnixNano":"${toUnixNano(s.endNs, s.originMs)}"`;
  out += `,"attributes":${attributesJson(s.attributes)}`;

  if (s.droppedAttributes) out += `,"droppedAttributesCount":${s.droppedAttributes}`;

  if (s.events.length) {
    out += `,"events":[${s.events
      .map(
        (e) =>
          `{"timeUnixNano":"${toUnixNano(e.timeNs, s.originMs)}","name":${quote(e.name)},"attributes":${attributesJson(e.attributes)}}`,
      )
      .join(',')}]`;
  }

  if (s.droppedEvents) out += `,"droppedEventsCount":${s.droppedEvents}`;

  if (s.links.length) {
    out += `,"links":[${s.links
      .map(
        (l) =>
          `{"traceId":"${l.traceId}","spanId":"${l.spanId}"${l.traceState ? `,"traceState":${quote(l.traceState)}` : ''},"attributes":${attributesJson(l.attributes)}${l.traceFlags === undefined ? '' : `,"flags":${l.traceFlags & 0xff}`}}`,
      )
      .join(',')}]`;
  }

  const status = s.status.message
    ? `{"code":${s.status.code},"message":${quote(s.status.message)}}`
    : `{"code":${s.status.code}}`;

  return `${out},"status":${status},"flags":${spanFlags(s)}}`;
}

/**
 * The OTLP/HTTP JSON body for a batch of spans (`ExportTraceServiceRequest`), written as text
 * directly: the export runs on the app's thread, so it skips building and stringifying an
 * object tree per span.
 */
export function encodeSpansJson(spans: readonly SpanData[], resource: KeyValue[]): string {
  let body = '';

  for (let i = 0; i < spans.length; i++) body += (i ? ',' : '') + spanJson(spans[i]!);

  return `{"resourceSpans":[{"resource":{"attributes":${JSON.stringify(resource)}},"scopeSpans":[{"scope":${JSON.stringify(TELEMETRY_SCOPE)},"spans":[${body}]}]}]}`;
}
