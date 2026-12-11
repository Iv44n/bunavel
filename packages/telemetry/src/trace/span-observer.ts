import {
  type CallEnd,
  type CallObserver,
  type CallOp,
  httpDetails,
  type ObservedCall,
} from '@bunavel/core/internal';
import type { SpanContext } from '../interfaces/span-context.interface';
import { SpanKind, SpanStatusCode } from '../interfaces/span-data.interface';
import { Span, safeString } from './span';
import { contextOf, incoming, isEntry, resolveUnsampled, UNSAMPLED } from './span-lookup';
import { formatTraceparent, TRACEPARENT_HEADER, TRACESTATE_HEADER } from './trace-context';
import type { Tracer } from './tracer';

export { spanOf } from './span-lookup';

function kindOf(call: ObservedCall): SpanKind {
  switch (call.kind) {
    case 'server':
      return call.op === 'event' ? SpanKind.CONSUMER : SpanKind.SERVER;
    case 'client':
      return SpanKind.CLIENT;
    case 'producer':
      return SpanKind.PRODUCER;
    case 'consumer':
      return SpanKind.CONSUMER;
    default:
      return SpanKind.INTERNAL;
  }
}

/** OpenTelemetry span names: `GET /users/:id`, `process orders`, `send sum`, `command CreateUser`. */
function nameOf(call: ObservedCall): string {
  switch (call.op) {
    case 'rpc':
    case 'event':
    case 'job':
      return call.kind === 'client' || call.kind === 'producer'
        ? `send ${call.name}`
        : `process ${call.name}`;
    case 'command':
    case 'query':
      return `${call.op} ${call.name}`;
    case 'cqrs.event':
      return `event ${call.name}`;

    case 'http': {
      const route = call.attributes['http.route'];

      return typeof route === 'string'
        ? `${call.attributes['http.request.method']} ${route}`
        : call.name;
    }

    default:
      return call.name;
  }
}

/**
 * The tracer's part in every observed call: a span per call (child of the incoming
 * `traceparent` for requests and messages, else of the enclosing call's span), its ids on
 * the call for log lines, and `traceparent`/`tracestate` written into outgoing calls.
 */
export class SpanObserver implements CallObserver {
  /** A sampler that never samples makes no spans: nothing to time. */
  readonly timed: boolean;

  constructor(
    readonly tracer: Tracer,
    private readonly ops: ReadonlySet<CallOp>,
  ) {
    this.timed = tracer.sampler.constant !== false;
  }

  start(call: ObservedCall): void {
    if (!this.ops.has(call.op)) return;

    // A sampler that never samples needs no parent to decide: no span, no ids, no header
    // read, until something logs or propagates the call (see resolveUnsampled).
    if (this.tracer.sampler.constant === false) {
      call.span = UNSAMPLED;
      call.traceResolver = resolveUnsampled;

      return;
    }

    const parent: SpanContext | undefined =
      (isEntry(call) ? incoming(call) : undefined) ?? contextOf(call.parent);
    const span = this.tracer.startSpan(
      nameOf(call),
      kindOf(call),
      parent,
      call.startNs,
      call.attributes,
    );

    call.span = span;
    call.setTrace(span.traceId, span.spanId);
    // Only a span that records reads the request's path and user agent.
    const http = span.isRecording() ? httpDetails(call) : undefined;

    if (http) span.setAttributes({ 'url.path': http.path, 'user_agent.original': http.userAgent });
  }

  end(call: ObservedCall, result: CallEnd): void {
    const span = call.span;

    if (!(span instanceof Span)) return;

    if (span.isRecording()) {
      if (call.name !== span.name && call.op === 'span') span.updateName(call.name);

      // Attributes set while it ran (start() copied those it began with).
      if (call.attributesChanged) span.setAttributes(call.attributes);

      if (result.attributes) span.setAttributes(result.attributes);

      const status = result.status;

      if (status !== undefined && (call.op === 'http' || call.op === 'fetch'))
        span.setAttribute('http.response.status_code', status);

      const error = result.error ?? call.error;
      const badStatus =
        status !== undefined &&
        ((call.op === 'http' && status >= 500) || (call.op === 'fetch' && status >= 400));

      if (error !== undefined) {
        span.recordException(error);
        span.setAttribute(
          'error.type',
          error instanceof Error ? error.name || 'Error' : typeof error,
        );
        span.setStatus(
          SpanStatusCode.ERROR,
          error instanceof Error ? safeString(error.message) : safeString(error),
        );
      } else if (badStatus) {
        span.setAttribute('error.type', String(status));
        span.setStatus(SpanStatusCode.ERROR);
      } else if (result.failed) {
        span.setStatus(SpanStatusCode.ERROR);
      }
    }

    span.end(call.startNs + Math.max(call.durationNs, 0));
  }

  inject(call: ObservedCall, set: (key: string, value: string) => void): void {
    const ctx = contextOf(call);

    if (!ctx) return;

    set(TRACEPARENT_HEADER, formatTraceparent(ctx));

    if (ctx.traceState) set(TRACESTATE_HEADER, ctx.traceState);
  }
}
