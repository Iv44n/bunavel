import {
  type SpanAttributes,
  type SpanData,
  SpanStatusCode,
} from '../interfaces/span-data.interface';
import type { CollapseRun } from '../interfaces/collapse-run.interface';
import type { ResolvedCollapse } from '../interfaces/span-collapse.interface';
import { COLLAPSED } from '../telemetry.constants';
import { ownAttribute } from './own-attribute';

/** Whole nanoseconds: always an OTLP int, whatever the value. */
const whole = (ns: number): number => (Number.isFinite(ns) ? Math.round(ns) : 0);

/**
 * The span standing for a run's folded spans: their name, kind and parent, from the first
 * folded start to the last folded end, with the run's key attributes and its counts.
 */
export function summarySpan(
  run: CollapseRun,
  sample: SpanData,
  options: ResolvedCollapse,
): SpanData {
  const attributes: SpanAttributes = {};

  for (const name of options.keyNames) {
    const value = ownAttribute(sample.attributes, name);

    if (value !== undefined) attributes[name] = value;
  }

  attributes[COLLAPSED.count] = run.folded;
  attributes[COLLAPSED.runCount] = run.spans;
  attributes[COLLAPSED.runErrors] = run.errors;
  attributes[COLLAPSED.totalNs] = whole(run.totalNs);
  attributes[COLLAPSED.minNs] = whole(run.minNs);
  attributes[COLLAPSED.maxNs] = whole(run.maxNs);

  return {
    name: sample.name,
    kind: sample.kind,
    traceId: sample.traceId,
    // The first folded span's id: never exported itself, so unique, and the log lines written
    // inside it link to the summary.
    spanId: sample.spanId,
    parentSpanId: sample.parentSpanId,
    parentRemote: false,
    traceState: sample.traceState,
    traceFlags: sample.traceFlags,
    startNs: run.startNs,
    endNs: run.endNs,
    originMs: sample.originMs,
    attributes,
    events: [],
    links: [],
    status: { code: SpanStatusCode.UNSET },
    droppedAttributes: 0,
    droppedEvents: 0,
  };
}
