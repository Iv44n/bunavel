import {
  type Attributes,
  currentObservedCall,
  Instrumentation,
  observe,
} from '@bunavel/core/internal';
import type { SpanContext } from '../interfaces/span-context.interface';
import { SpanKind } from '../interfaces/span-data.interface';
import { telemetryOf } from '../telemetry';
import type { Span } from './span';
import { contextOf, spanOf } from './span-lookup';
import { tracedFetch } from './traced-fetch';

/** The app whose tracer the current code reports to: the current call's, else the latest. */
export function currentInstrumentation(): Instrumentation | undefined {
  return currentObservedCall()?.instrumentation ?? Instrumentation.latest;
}

/**
 * Tracing from app code. The active span is the current request's, message's, job's (or a
 * span started with `startActiveSpan()`/`@Span()` inside it), found through the same
 * AsyncLocalStorage the framework's calls use.
 */
export const trace = {
  /** The active span, if code runs in a traced call. */
  active(): Span | undefined {
    return spanOf(currentObservedCall());
  },

  /** The active span's context (trace id, span id, flags). */
  activeContext(): SpanContext | undefined {
    return contextOf(currentObservedCall());
  },

  /**
   * Runs `fn` in a new span, child of the active one, ended when `fn` returns or settles (an
   * error marks it failed). Without TelemetryModule, `fn` runs as is.
   */
  startActiveSpan<R>(
    name: string,
    fn: (span: Span | undefined) => R,
    options: { attributes?: Attributes } = {},
  ): R {
    return observe(
      currentInstrumentation(),
      () => ({
        kind: 'internal',
        op: 'span',
        name,
        attributes: options.attributes && { ...options.attributes },
      }),
      () => fn(trace.active()),
    );
  },

  /** A span you end yourself (`span.end()`), child of the active one; not made active. */
  startSpan(
    name: string,
    options: { kind?: SpanKind; attributes?: Attributes } = {},
  ): Span | undefined {
    const tracer = telemetryOf(currentInstrumentation())?.tracer;

    return tracer?.startSpan(
      name,
      options.kind ?? SpanKind.INTERNAL,
      trace.activeContext(),
      undefined,
      options.attributes,
    );
  },

  /** Writes the current context (`traceparent`, `tracestate`, the request id) into outgoing headers. */
  inject(carrier: Headers | Record<string, string>): void {
    const set =
      carrier instanceof Headers
        ? (k: string, v: string) => carrier.set(k, v)
        : (k: string, v: string) => void (carrier[k] = v);

    currentInstrumentation()?.inject(set);
  },

  /** fetch() with a client span and trace context headers. */
  fetch: tracedFetch,
};
