import type { SpanData } from '../interfaces/span-data.interface';
import { TELEMETRY_SCOPE } from '../telemetry.constants';
import type { AnyValue, KeyValue } from './otlp-json';
import { keyValues, spanFlags, toUnixNano } from './otlp-json';
import { ProtoWriter } from './proto-writer';

// Field numbers from opentelemetry-proto (common/v1, resource/v1, trace/v1).

export function writeAnyValue(w: ProtoWriter, v: AnyValue): void {
  if ('stringValue' in v) w.text(1, v.stringValue);
  else if ('boolValue' in v) w.bool(2, v.boolValue);
  else if ('intValue' in v) w.int64(3, BigInt(v.intValue));
  else if ('doubleValue' in v) w.double(4, v.doubleValue);
  else
    w.message(5, (a) =>
      v.arrayValue.values.forEach((x) => a.message(1, (i) => writeAnyValue(i, x))),
    );
}

export function writeKeyValues(w: ProtoWriter, field: number, kvs: KeyValue[]): void {
  for (const kv of kvs)
    w.message(field, (m) => {
      m.string(1, kv.key);
      m.message(2, (v) => writeAnyValue(v, kv.value));
    });
}

export function writeResource(w: ProtoWriter, resource: KeyValue[]): void {
  w.message(1, (r) => writeKeyValues(r, 1, resource));
}

export function writeScope(w: ProtoWriter): void {
  w.message(1, (s) => {
    s.string(1, TELEMETRY_SCOPE.name);
    s.string(2, TELEMETRY_SCOPE.version);
  });
}

function writeSpan(w: ProtoWriter, s: SpanData): void {
  w.hex(1, s.traceId);
  w.hex(2, s.spanId);
  w.string(3, s.traceState);
  w.hex(4, s.parentSpanId);
  w.string(5, s.name);
  w.uint(6, s.kind);
  w.fixed64(7, BigInt(toUnixNano(s.startNs, s.originMs)));
  w.fixed64(8, BigInt(toUnixNano(s.endNs, s.originMs)));
  writeKeyValues(w, 9, keyValues(s.attributes));
  w.uint(10, s.droppedAttributes);

  for (const e of s.events)
    w.message(11, (m) => {
      m.fixed64(1, BigInt(toUnixNano(e.timeNs, s.originMs)));
      m.string(2, e.name);
      writeKeyValues(m, 3, keyValues(e.attributes));
    });

  w.uint(12, s.droppedEvents);

  for (const l of s.links)
    w.message(13, (m) => {
      m.hex(1, l.traceId);
      m.hex(2, l.spanId);
      m.string(3, l.traceState);
      writeKeyValues(m, 4, keyValues(l.attributes));

      if (l.traceFlags !== undefined) m.fixed32(6, l.traceFlags & 0xff);
    });

  w.message(15, (st) => {
    st.string(2, s.status.message);
    st.uint(3, s.status.code);
  });
  w.fixed32(16, spanFlags(s));
}

/** The OTLP/HTTP protobuf body for a batch of spans (`ExportTraceServiceRequest`). */
export function encodeSpansProto(
  spans: readonly SpanData[],
  resource: KeyValue[],
): Uint8Array<ArrayBuffer> {
  const w = new ProtoWriter();

  w.message(1, (rs) => {
    writeResource(rs, resource);
    rs.message(2, (ss) => {
      writeScope(ss);

      for (const s of spans) ss.message(2, (m) => writeSpan(m, s));
    });
  });

  return w.finish();
}
