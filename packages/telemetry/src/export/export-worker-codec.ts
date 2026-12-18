import { attributeValue } from '@bunavel/core/internal';
import type { ExportWorkerJob } from '../interfaces/export-worker.interface';
import type { KeyValue } from './otlp-json';
import type { SpanAttributes, SpanData } from '../interfaces/span-data.interface';

/**
 * How a non-finite number crosses to the worker: JSON has no NaN or Infinity, and the main
 * thread's encoders write them (a double in protobuf, 0 in JSON), so the worker must see them.
 * The marker is `{ __bunavelNumber: { n: 'NaN' } }`: an object inside an object, a shape no
 * attributes or headers object takes once normalised (their values are strings, numbers,
 * booleans and string arrays), so an attribute named `__bunavelNumber` is never mistaken for one.
 */
const NON_FINITE = '__bunavelNumber';

const nonFinite = (n: number) => ({ [NON_FINITE]: { n: String(n) } });

function soleKey(value: unknown, key: string): unknown {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;

  const keys = Object.keys(value);

  return keys.length === 1 && keys[0] === key ? (value as Record<string, unknown>)[key] : undefined;
}

/** A marker's number, or undefined when `value` isn't exactly a marker. */
function markerNumber(value: unknown): number | undefined {
  const text = soleKey(soleKey(value, NON_FINITE), 'n');

  return text === 'NaN' || text === 'Infinity' || text === '-Infinity' ? Number(text) : undefined;
}

/** JSON.parse reviver: a non-finite number marker back to the number. */
function revive(_key: string, value: unknown): unknown {
  return markerNumber(value) ?? value;
}

/**
 * Attributes as the main thread's encoders would read them (through attributeValue): a BigInt
 * as its text, an array as its items' text, anything else that isn't a string, number or
 * boolean (a Date, an object, a function) left out. A non-finite number becomes a marker. The
 * same object comes back when nothing needs changing, as for every attribute set through
 * setAttribute().
 */
function plainAttributes(
  attributes: SpanAttributes | undefined,
  marked: { revive: boolean },
): SpanAttributes | undefined {
  if (!attributes) return attributes;

  let out: Record<string, unknown> | undefined;

  for (const key in attributes) {
    const raw: unknown = attributes[key];
    const t = typeof raw;

    if (t === 'string' || t === 'boolean' || (t === 'number' && Number.isFinite(raw))) continue;

    out ??= { ...attributes };
    const value = attributeValue(raw);

    if (value === undefined) delete out[key];
    else if (typeof value === 'number') {
      out[key] = nonFinite(value);
      marked.revive = true;
    } else out[key] = value;
  }

  return (out as SpanAttributes | undefined) ?? attributes;
}

/**
 * A span as plain data for the worker: a recording span is a class (getters, private state,
 * the sink function). Its times stay relative to this thread's clock, with the epoch offset
 * to read them; attributes, the events' and the links' included, are normalised as above.
 */
function plainSpan(s: SpanData, origin: number, marked: { revive: boolean }): SpanData {
  return {
    name: s.name,
    kind: s.kind,
    traceId: s.traceId,
    spanId: s.spanId,
    parentSpanId: s.parentSpanId,
    parentRemote: s.parentRemote,
    traceState: s.traceState,
    traceFlags: s.traceFlags,
    startNs: s.startNs,
    endNs: s.endNs,
    originMs: s.originMs ?? origin,
    attributes: plainAttributes(s.attributes, marked) ?? {},
    events: s.events.map((e) => ({
      name: e.name,
      timeNs: e.timeNs,
      attributes: plainAttributes(e.attributes, marked),
    })),
    links: s.links.map((l) => ({
      traceId: l.traceId,
      spanId: l.spanId,
      traceState: l.traceState,
      traceFlags: l.traceFlags,
      attributes: plainAttributes(l.attributes, marked),
    })),
    status: { code: s.status.code, message: s.status.message },
    droppedAttributes: s.droppedAttributes,
    droppedEvents: s.droppedEvents,
  };
}

/**
 * Metrics through a JSON replacer (they go out once an interval: its cost doesn't matter):
 * non-finite numbers (an Infinity bucket boundary, a NaN attribute) as markers, a BigInt
 * value as text but a BigInt item of an array left out (null, which the encoders skip), and
 * objects with a toJSON (a Date) left out: what attributeValue() makes of them on this thread.
 */
function metricsReplacer(this: Record<string, unknown>, key: string, value: unknown): unknown {
  const raw = this[key];

  if (typeof raw === 'number' && !Number.isFinite(raw)) return nonFinite(raw);

  if (typeof raw === 'bigint') return Array.isArray(this) ? undefined : raw.toString();

  if (typeof raw === 'object' && raw !== null && 'toJSON' in raw) return undefined;

  // A hand-made value shaped like a marker: an object, which the encoders leave out anyway.
  if (markerNumber(raw) !== undefined) return undefined;

  return value;
}

/**
 * A job as JSON text for the worker (a string skips structured clone: stringify plus the post
 * costs a fraction of cloning the objects), and whether the worker must revive markers in
 * it. Throws when the payload can't be serialised (a cycle): send it from this thread then.
 */
export function serializeJob(job: ExportWorkerJob): { text: string; revive: boolean } {
  if (job.signal === 'metrics') return { text: JSON.stringify(job, metricsReplacer), revive: true };

  const marked = { revive: false };
  const items = job.items.map((s) => plainSpan(s, job.origin, marked));
  const resource = plainResource(job.resource, marked);

  return { text: JSON.stringify({ ...job, items, resource }), revive: marked.revive };
}

/** The resource with its non-finite doubles (a `resource` option of Infinity) as markers. */
function plainResource(resource: KeyValue[], marked: { revive: boolean }): KeyValue[] {
  const odd = (kv: KeyValue) => 'doubleValue' in kv.value && !Number.isFinite(kv.value.doubleValue);

  if (!resource.some(odd)) return resource;

  marked.revive = true;

  return resource.map((kv) =>
    odd(kv)
      ? {
          key: kv.key,
          value: {
            doubleValue: nonFinite((kv.value as { doubleValue: number }).doubleValue) as never,
          },
        }
      : kv,
  );
}

/** The worker's side of serializeJob(). */
export function parseJob(text: string, withMarkers: boolean): ExportWorkerJob {
  return (withMarkers ? JSON.parse(text, revive) : JSON.parse(text)) as ExportWorkerJob;
}
