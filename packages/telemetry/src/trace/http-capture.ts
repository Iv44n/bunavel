import { type CallEnd, type ObservedCall, readableHeaders } from '@bunavel/core/internal';
import type { ResolvedHttpCapture } from '../interfaces/resolved-http-capture.interface';
import { CAPTURE_HOOK_TIMEOUT_MS, DEFAULT_SPAN_LIMITS } from '../telemetry.constants';
import { budgetHeaders, headerAttributes } from '../utils/capture-headers';
import type { Span } from './span';

/** Attributes left free for an `onResponse` hook's own, at least. */
const HOOK_ROOM = 16;

/** What went wrong in capture, each said once per process. */
const reported = new Set<'hook' | 'headers' | 'capture'>();

function warnOnce(kind: 'hook' | 'headers' | 'capture', message: string, error: unknown): void {
  if (reported.has(kind)) return;

  reported.add(kind);

  try {
    console.warn(
      `[bunavel:telemetry] ${message} (reported once):`,
      error instanceof Error ? error.message : error,
    );
  } catch {}
}

/** A capture hook threw or rejected: never thrown into the request. */
export function report(error: unknown): void {
  warnOnce('hook', 'a tracing.capture hook failed', error);
}

/** Anything else in capture failed: the span ends without it. */
export function reportCapture(error: unknown): void {
  warnOnce('capture', 'tracing.capture failed', error);
}

/** Capturing the listed headers failed: the span goes on without them. */
export function reportHeaders(error: unknown): void {
  warnOnce('headers', 'capturing tracing.capture headers failed', error);
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return typeof (value as PromiseLike<unknown> | null)?.then === 'function';
}

/** `promise` settled, or the hook timeout passed: never rejects. */
function within(promise: PromiseLike<unknown>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, CAPTURE_HOOK_TIMEOUT_MS);
    (timer as { unref?: () => void }).unref?.();
  });

  return Promise.race([Promise.resolve(promise).then(() => {}, report), timeout]).finally(() =>
    clearTimeout(timer),
  );
}

/** The response's headers where reading them changes nothing (not a file, not used up). */
function responseHeaders(res: Response | undefined): Headers | undefined {
  if (!res) return undefined;

  try {
    return readableHeaders(res);
  } catch {
    // A body read or locked already: no copy can be made to probe it.
    return res.headers;
  }
}

/**
 * `tracing.capture` on HTTP server spans: the listed request and response headers, and the
 * app's hooks. Bodies are never read here; a hook that wants one reads it.
 */
export class HttpCapture {
  /** What `onRequest` returned, per request. */
  private readonly started = new WeakMap<ObservedCall, unknown>();

  constructor(private readonly o: ResolvedHttpCapture) {}

  /**
   * As a recorded request starts: `onRequest`, inside its span. A throw is reported; what it
   * returns, a promise that rejects included, is kept for `onResponse` as `started`.
   */
  start(call: ObservedCall, span: Span): void {
    const hook = this.o.onRequest;
    const request = call.request;

    if (!hook || !request) return;

    try {
      const started = call.run(() => hook({ request, span }));

      // A rejection is the hook's to handle in onResponse; never an unhandled one. Only a
      // real promise: calling then() on a lazy thenable would start its work.
      if (started instanceof Promise) started.catch(() => {});

      this.started.set(call, started);
    } catch (error) {
      report(error);
    }
  }

  /**
   * As a recorded request ends: its listed headers on `span`, then `onResponse`. A promise
   * when the hook is still running (it never rejects); undefined otherwise. A failure in one
   * never stops the other.
   */
  finish(call: ObservedCall, result: CallEnd, span: Span): Promise<void> | undefined {
    const request = call.request;

    if (!request) return undefined;

    const o = this.o;
    const res = result.response;

    if (o.requestHeaders.length > 0 || o.responseHeaders.length > 0) {
      try {
        this.headers(request, res, span);
      } catch (error) {
        reportHeaders(error);
      }
    }

    const hook = o.onResponse;
    const started = this.started.get(call);

    this.started.delete(call);

    if (!hook) return undefined;

    try {
      // Inside the request's call: trace.active() is its span, logs carry its ids.
      const out = call.run(() =>
        hook({
          request,
          response: res,
          status: result.status,
          error: result.error ?? call.error,
          durationMs: Math.max(call.durationNs, 0) / 1e6,
          span,
          started,
        }),
      );

      return isThenable(out) ? within(out) : undefined;
    } catch (error) {
      report(error);

      return undefined;
    }
  }

  /**
   * The listed headers, in the room the span has left: half of it when `onResponse` may add
   * attributes of its own (at least 16 kept free), shared between request and response.
   * Headers past the room count as dropped attributes.
   */
  private headers(request: Request, res: Response | undefined, span: Span): void {
    const o = this.o;
    const req =
      o.requestHeaders.length > 0
        ? headerAttributes(
            request.headers,
            o.requestHeaders,
            o.secretHeaders,
            'http.request.header',
          )
        : {};
    const response = o.responseHeaders.length > 0 ? responseHeaders(res) : undefined;
    const resAttrs = response
      ? headerAttributes(response, o.responseHeaders, o.secretHeaders, 'http.response.header')
      : {};
    const left = DEFAULT_SPAN_LIMITS.attributeCount - Object.keys(span.attributes).length;
    const room = o.onResponse ? left - Math.max(HOOK_ROOM, Math.ceil(left / 2)) : left;
    const kept = budgetHeaders(req, resAttrs, room);
    const cut = Object.keys(req).length + Object.keys(resAttrs).length - Object.keys(kept).length;

    span.setAttributes(kept);
    span.droppedAttributes += cut;
  }
}
