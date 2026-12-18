import type { ObservedCall } from '@bunavel/core/internal';
import type { SpanContext } from '../interfaces/span-context.interface';
import { newSpanId, newTraceId } from './ids';
import { Span } from './span';
import { parseTraceparent, TRACEPARENT_HEADER, TRACESTATE_HEADER } from './trace-context';

/**
 * What a sampled-out call holds instead of a span (one object for all of them): its ids are
 * only made, and its incoming `traceparent` only read, when something logs or propagates.
 */
export const UNSAMPLED = Object.freeze({ unsampled: true });

/** The nearest call, itself or an ancestor, that a tracer handled. */
export function tracedOf(call: ObservedCall | undefined): ObservedCall | undefined {
  for (let c = call; c; c = c.parent) if (c.span instanceof Span || c.span === UNSAMPLED) return c;

  return undefined;
}

/** The nearest span of a call or its ancestors (recording or not); none for a deferred one. */
export function spanOf(call: ObservedCall | undefined): Span | undefined {
  const traced = tracedOf(call);

  return traced?.span instanceof Span ? traced.span : undefined;
}

/** The span context code in `call` runs under, ids of a deferred call made now. */
export function contextOf(call: ObservedCall | undefined): SpanContext | undefined {
  const traced = tracedOf(call);

  if (!traced) return undefined;

  if (traced.span instanceof Span) return traced.span.context;

  const traceId = traced.traceId!; // runs the resolver

  return { traceId, spanId: traced.spanId!, traceFlags: 0, traceState: traced.traceState };
}

/** Whether the call starts from incoming context (a request, a message, a root job). */
export function isEntry(call: ObservedCall): boolean {
  return (
    (call.kind === 'server' || call.kind === 'consumer' || call.parent === undefined) &&
    (call.request !== undefined || call.carrier !== undefined)
  );
}

/** The incoming context of an entry call, read from its carrier. */
export function incoming(call: ObservedCall): SpanContext | undefined {
  const carrier = call.carrier!;

  return parseTraceparent(carrier.get(TRACEPARENT_HEADER), carrier.get(TRACESTATE_HEADER));
}

/**
 * A deferred call's ids, when first asked for: the incoming trace (or the enclosing call's)
 * with a span id of its own, unsampled, or a new trace.
 */
export function resolveUnsampled(call: ObservedCall): void {
  const parent = (isEntry(call) ? incoming(call) : undefined) ?? contextOf(call.parent);

  call.traceState = parent?.traceState;
  call.setTrace(parent?.traceId ?? newTraceId(), newSpanId());
}
