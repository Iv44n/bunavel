import type { Span } from '../trace/span';

/** Which headers go on HTTP server spans: only the ones listed (any case). */
export interface HttpHeaderCaptureOptions {
  /** Request headers, as `http.request.header.<name>`. */
  request?: string[];
  /** Response headers, as `http.response.header.<name>`. */
  response?: string[];
}

/** What `onRequest` gets: the request as it starts, and its span. */
export interface HttpRequestHookContext {
  request: Request;
  span: Span;
}

/** What `onResponse` gets: the request, how it ended, its span, and what `onRequest` returned. */
export interface HttpResponseHookContext {
  request: Request;
  /**
   * The response sent, the rendered error response included when the handler threw (test
   * `error` or `status` to tell). Undefined only for a WebSocket upgrade, or an error that
   * escaped the responder. Read its body through `response.clone()`: reading it leaves the
   * client nothing.
   */
  response: Response | undefined;
  /** The status sent (the error response's when the handler threw). */
  status: number | undefined;
  /** What the handler threw, if it did. */
  error: unknown;
  /** How long the request took, in milliseconds. */
  durationMs: number;
  span: Span;
  /** What `onRequest` returned for this request. */
  started: unknown;
}

/**
 * Request and response headers on HTTP server spans, from allowlists, and hooks for whatever
 * else an app wants on them. Bodies are never captured automatically: they carry passwords,
 * tokens and personal data no redactor finds reliably. An app that wants one reads it in the
 * hooks, and redacts it, itself.
 */
export interface HttpCaptureOptions {
  /** Headers to capture. Nothing by default. */
  headers?: HttpHeaderCaptureOptions;
  /**
   * Called as a recorded request starts, inside its span. Whatever it returns is handed to
   * `onResponse` as `started` (a `request.clone().text()` promise: the handler reads the
   * original). A throw is caught and reported once; a returned promise that rejects isn't
   * reported: it reaches `onResponse` as `started`, to handle there.
   */
  onRequest?: (ctx: HttpRequestHookContext) => unknown;
  /**
   * Called as a recorded request ends, before its span does: set attributes on `ctx.span`.
   * A returned promise delays the span's end by up to a second. Flush and shutdown don't
   * wait for it: a span whose hook is still running when the exporter closes is dropped
   * (counted in `stats.dropped`). A throw or a rejection is caught, and reported once.
   */
  onResponse?: (ctx: HttpResponseHookContext) => void | Promise<void>;
}
