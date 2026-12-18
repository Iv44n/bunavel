import { currentObservedCall } from '@bunavel/core/internal';
import { SpanKind, SpanStatusCode } from '../interfaces/span-data.interface';
import { contextOf } from '../trace/span-lookup';
import type { Tracer } from '../trace/tracer';
import { errorSummary } from './exception-attributes';
import type { UnhandledOrigin } from './unhandled-errors';

/**
 * An escaped error as a span of its own, named after the process event: ERROR, with the
 * `exception` event, always sampled. Bun doesn't keep the async context in these events,
 * so it's usually the root of a trace of its own; when a span's context is current, it's
 * linked. A span rather than a log record: the error reaches every tracing backend.
 */
export function recordUnhandled(tracer: Tracer, error: unknown, origin: UnhandledOrigin): void {
  const active = contextOf(currentObservedCall());
  const span = tracer.startSpan(origin, SpanKind.INTERNAL, undefined, undefined, undefined, true);

  span.priority = true;

  try {
    if (active)
      span.addLink({
        traceId: active.traceId,
        spanId: active.spanId,
        traceFlags: active.traceFlags,
        traceState: active.traceState,
      });

    const { type, message } = errorSummary(error);

    span.recordException(error);
    span.setAttribute('error.type', type);
    span.setStatus(SpanStatusCode.ERROR, message);
  } catch {
    // A getter that throws, a revoked Proxy: the exception event is what matters.
  } finally {
    span.end();
  }
}
