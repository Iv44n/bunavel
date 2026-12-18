import { AsyncLocalStorage } from 'node:async_hooks';
import type {
  AttributeValue,
  Attributes,
  CallEnd,
  CallKind,
  CallOp,
  CallStart,
  Carrier,
} from '../interfaces/observed-call.interface';
import { currentCall, exitCall, setKeepObserved } from '../call/call-scope';
import { attributeValue } from './attribute-value';
import type { HttpDetails } from './http-details';
import type { Instrumentation } from './instrumentation';

const observed = new AsyncLocalStorage<ObservedCall>();

/** A call scope (an HTTP Context, an RpcContext) its observed call rides on. */
interface CarriesObserved {
  _observed?: ObservedCall;
}

// runOutsideCall() leaves the call scope; the observed call riding on it comes along, unless
// an inner one (run()) is current, which stays as it is.
setKeepObserved((call, fn) => {
  const riding = (call as CarriesObserved)._observed;

  return riding && observed.getStore() === undefined ? observed.run(riding, fn) : fn();
});

/**
 * One call the framework observes for its loggers and tracers: an HTTP request, a message, a
 * job, a command. Observers keep their per-call state on it (the request id, the span), and
 * log lines written while it runs read it through one AsyncLocalStorage lookup.
 */
export class ObservedCall {
  /** Bun.nanoseconds() when it began; 0 when no observer times calls (see CallObserver.timed). */
  readonly startNs: number;
  readonly kind: CallKind;
  readonly op: CallOp;
  name: string;
  attributes: Attributes;
  private _carrier: Carrier | undefined;
  /** The HTTP request served, if this is one (see httpDetails()). */
  readonly request: Request | undefined;
  /** A database call's statement, unsanitized (see CallStart.statement). */
  readonly statement: string | undefined;
  /** @internal httpDetails()'s cache. */
  http: HttpDetails | undefined;
  /** The request id log lines carry: the parent's, or one an observer assigned. */
  requestId: string | undefined;
  /** Fields added with `logger.assign()`, copied on write so a parent's stay its own. */
  fields: Readonly<Record<string, unknown>> | undefined;
  private _traceId: string | undefined;
  private _spanId: string | undefined;
  /** The incoming `tracestate`, kept by a tracer that resolved the ids lazily. */
  traceState: string | undefined;
  /**
   * Set by a tracer that defers the ids (a sampled-out call): called once, on first read of
   * `traceId` or `spanId`, so a call nobody logs or propagates never reads its headers.
   */
  traceResolver: ((call: ObservedCall) => void) | undefined;

  /**
   * Where incoming context is read: the one given, or an HTTP request's headers (made on
   * first use: most requests never need one).
   */
  get carrier(): Carrier | undefined {
    if (this._carrier === undefined && this.request) {
      const req = this.request;

      this._carrier = { get: (key) => req.headers.get(key) };
    }

    return this._carrier;
  }

  /** The trace id log lines carry for correlation (set by a tracer). */
  get traceId(): string | undefined {
    if (this.traceResolver) this.resolveTrace();

    return this._traceId;
  }

  get spanId(): string | undefined {
    if (this.traceResolver) this.resolveTrace();

    return this._spanId;
  }

  /** Sets the ids a tracer assigned (and drops a pending resolver). */
  setTrace(traceId: string, spanId: string): void {
    this.traceResolver = undefined;
    this._traceId = traceId;
    this._spanId = spanId;
  }

  private resolveTrace(): void {
    const resolve = this.traceResolver!;

    this.traceResolver = undefined;
    resolve(this);
  }
  /** A tracer's own state for this call (its span). */
  span: unknown;
  /** The error it failed with (see fail()). */
  error: unknown;
  /** Response headers an observer wants sent (an echoed request id). */
  responseHeaders: Array<[string, string]> | undefined;
  durationNs = -1;
  /** Set by setAttribute(): attributes changed after observers' start(). */
  attributesChanged = false;
  ended = false;

  constructor(
    readonly instrumentation: Instrumentation,
    start: CallStart,
    readonly parent: ObservedCall | undefined,
  ) {
    this.startNs = instrumentation.timed ? Bun.nanoseconds() : 0;
    this.kind = start.kind;
    this.op = start.op;
    this.name = start.name;
    this.attributes = start.attributes ?? {};
    this._carrier = start.carrier;
    this.request = start.request;
    this.statement = start.statement;
    this.requestId = parent?.requestId;
    this.fields = parent?.fields;
  }

  /** Adds fields to every log line written in this call (and calls it starts) from now on. */
  assign(fields: Record<string, unknown>): void {
    this.fields = this.fields ? { ...this.fields, ...fields } : { ...fields };
  }

  setAttribute(key: string, value: AttributeValue | undefined): void {
    this.attributesChanged = true;
    // A value OpenTelemetry can't carry (null, an object) is dropped: see attributeValue().
    this.attributes[key] = attributeValue(value);
  }

  /** Records the error the call failed with; the first one wins. */
  fail(error: unknown): void {
    if (this.error === undefined) this.error = error;
  }

  /** Runs `fn` as the current observed call. */
  run<R>(fn: () => R): R {
    return observed.run(this, fn);
  }

  /**
   * Makes this the current observed call by riding on `scope` (the current call scope: an
   * HTTP Context, an RpcContext) instead of a second AsyncLocalStorage frame, when no other
   * observed call is current: every await in the request stays as cheap as without
   * observers. Returns false inside another observed call: use run() then.
   */
  rideOn(scope: object): boolean {
    if (observed.getStore() !== undefined) return false;

    (scope as CarriesObserved)._observed = this;

    return true;
  }

  /** Runs `fn` as the current observed call, riding on `scope` where it can (see rideOn()). */
  runOn<R>(scope: object, fn: () => R): R {
    return this.rideOn(scope) ? fn() : observed.run(this, fn);
  }

  /** Ends the call: observers log it, close its span, record its duration. Once. */
  end(result: CallEnd = {}): void {
    this.instrumentation.finish(this, result);
  }
}

/**
 * Runs `fn` with no current call and no observed call: where a server starts listening or a
 * timer is armed. Bun.serve handlers, sockets and timers keep the async context they were
 * created in, so one started inside a call (a bootstrap span, a request) would give every
 * later request or tick that call's request id and trace.
 */
export function runDetached<R>(fn: () => R): R {
  return observed.getStore() === undefined ? exitCall(fn) : observed.exit(() => exitCall(fn));
}

/**
 * The observed call this code runs in, if any: the innermost one started with run(), else
 * the one riding on the current call scope (rideOn()).
 */
export function currentObservedCall(): ObservedCall | undefined {
  return observed.getStore() ?? (currentCall() as CarriesObserved | undefined)?._observed;
}

/** Records `error` on the current observed call, if any (an unhandled error's span status). */
export function failObservedCall(error: unknown): void {
  currentObservedCall()?.fail(error);
}
