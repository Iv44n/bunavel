import {
  type CallEnd,
  type CallObserver,
  type CallOp,
  httpDetails,
  type ObservedCall,
} from '@bunavel/core/internal';
import type { ResolvedHttpCapture } from '../interfaces/resolved-http-capture.interface';
import type { ResolvedClientTracing } from '../interfaces/resolved-telemetry-options.interface';
import type { SpanContext } from '../interfaces/span-context.interface';
import { SpanKind, SpanStatusCode } from '../interfaces/span-data.interface';
import { clientParent, DEFAULT_CLIENTS, endClientFailure, startClientSpan } from './client-spans';
import { HttpCapture, reportCapture } from './http-capture';
import { errorSummary } from '../errors/exception-attributes';
import { Span } from './span';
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
  /** Listed headers and capture hooks on HTTP server spans; undefined (the default) does nothing. */
  private readonly capture: HttpCapture | undefined;

  constructor(
    readonly tracer: Tracer,
    readonly ops: ReadonlySet<CallOp>,
    capture?: ResolvedHttpCapture,
    private readonly clients: ResolvedClientTracing = DEFAULT_CLIENTS,
  ) {
    this.timed = tracer.sampler.constant !== false;
    this.capture = capture && new HttpCapture(capture);
  }

  /** A query or command it would make no span for is never built (see clientParent()). */
  accepts(op: CallOp, parent: ObservedCall | undefined): boolean {
    return (
      (op !== 'db' && op !== 'redis') ||
      clientParent(this.tracer, op, parent, this.clients) !== undefined
    );
  }

  start(call: ObservedCall): void {
    if (!this.ops.has(call.op)) return;

    if (call.op === 'db' || call.op === 'redis')
      return startClientSpan(this.tracer, call, this.clients);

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

    if (http) {
      span.setAttributes({ 'url.path': http.path, 'user_agent.original': http.userAgent });
      this.capture?.start(call, span);
    }
  }

  end(call: ObservedCall, result: CallEnd): void {
    const span = call.span;

    if (!(span instanceof Span)) return;

    let capturing: Promise<void> | undefined;

    // A query's or a command's failure, on a span that doesn't record (sampled out, skipped):
    // its error is still marked, so the spans it reaches record no message either.
    if (!span.isRecording() && (call.op === 'db' || call.op === 'redis'))
      endClientFailure(span, call, result, this.clients);

    if (span.isRecording()) {
      // A span renamed while it ran, or an LLM call whose model was read late.
      if (call.name !== span.name && (call.op === 'span' || call.op === 'fetch'))
        span.updateName(call.name);

      // Attributes set while it ran (start() copied those it began with).
      if (call.attributesChanged) span.setAttributes(call.attributes);

      if (result.attributes) span.setAttributes(result.attributes);

      const status = result.status;

      if (status !== undefined && (call.op === 'http' || call.op === 'fetch'))
        span.setAttribute('http.response.status_code', status);

      // A query's or a command's failure: never the driver's message (it quotes values).
      if (
        (call.op === 'db' || call.op === 'redis') &&
        endClientFailure(span, call, result, this.clients)
      ) {
        span.end(call.startNs + Math.max(call.durationNs, 0));

        return;
      }

      const error = result.error ?? call.error;
      const badStatus =
        status !== undefined &&
        ((call.op === 'http' && status >= 500) || (call.op === 'fetch' && status >= 400));

      if (error !== undefined) {
        const { type, message } = errorSummary(error);

        span.recordException(error);
        span.setAttribute('error.type', type);
        span.setStatus(SpanStatusCode.ERROR, message);
      } else if (badStatus) {
        span.setAttribute('error.type', String(status));
        span.setStatus(SpanStatusCode.ERROR);
      } else if (result.failed) {
        span.setStatus(SpanStatusCode.ERROR);
      }

      if (this.capture && call.op === 'http') {
        try {
          capturing = this.capture.finish(call, result, span);
        } catch (failure) {
          // Capture never costs the span: it ends without what failed (said once).
          reportCapture(failure);
        }
      }
    }

    const endNs = call.startNs + Math.max(call.durationNs, 0);

    // An onResponse hook still running: the span ends (at its own end time) once it's done,
    // or is lost (and counted dropped) if the processor closes first.
    if (capturing) {
      this.tracer.defer(capturing, span, () => span.end(endNs));
    } else span.end(endNs);
  }

  inject(call: ObservedCall, set: (key: string, value: string) => void): void {
    const ctx = contextOf(call);

    if (!ctx) return;

    set(TRACEPARENT_HEADER, formatTraceparent(ctx));

    if (ctx.traceState) set(TRACESTATE_HEADER, ctx.traceState);
  }
}
