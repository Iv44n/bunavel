/**
 * The role of an observed call, as OpenTelemetry names span kinds: a request served
 * (`server`), a request made (`client`), a message consumed or produced, or work inside the
 * process (`internal`).
 */
export type CallKind = 'server' | 'client' | 'producer' | 'consumer' | 'internal';

/** What an observed call is. Logs and metrics pick per operation; spans name it. */
export type CallOp =
  | 'http'
  | 'rpc'
  | 'event'
  | 'job'
  | 'schedule'
  | 'command'
  | 'query'
  | 'cqrs.event'
  | 'graphql'
  | 'fetch'
  | 'redis'
  | 'db'
  | 'span';

export type AttributeValue = string | number | boolean | readonly string[];
export type Attributes = Record<string, AttributeValue | undefined>;

/** Where incoming context is read from: HTTP headers, message headers, a plain record. */
export interface Carrier {
  get(key: string): string | null | undefined;
}

/** How an observed call starts. */
export interface CallStart {
  kind: CallKind;
  op: CallOp;
  /** Span name: `GET /users/:id`, a message pattern, a job name. */
  name: string;
  /** OpenTelemetry semantic attributes (`http.request.method`, `messaging.system`...). */
  attributes?: Attributes;
  /** Incoming context (a server or consumer call): `traceparent`, `x-request-id`. */
  carrier?: Carrier;
  /** Starts a new trace even inside another call (a scheduled tick, a job). */
  root?: boolean;
  /** An HTTP request served: observers read its URL and headers only if they need them (see httpDetails). */
  request?: Request;
  /**
   * A database call's statement as sent (SQL text with placeholders), never its parameter
   * values. It may still hold literals written into the text: observers that record it
   * sanitize it first (see `db.query.text`).
   */
  statement?: string;
}

/** How an observed call ended. */
export interface CallEnd {
  /** The error it failed with, if any. */
  error?: unknown;
  /** HTTP status, or a transport's status code. */
  status?: number;
  /** Response body size, when known. */
  bytes?: number;
  /** The HTTP response, for observers that read it (its Content-Length). */
  response?: Response;
  /** For calls without an error object: whether it failed. Default: `error` set. */
  failed?: boolean;
  /**
   * How it ended, when neither ok nor failed: `'deferred'` for a job BullMQ moved to delayed,
   * waiting or rate-limited by throwing (not an error: no error log, no ERROR span).
   */
  outcome?: 'deferred';
  /** Attributes known only at the end. */
  attributes?: Attributes;
}
