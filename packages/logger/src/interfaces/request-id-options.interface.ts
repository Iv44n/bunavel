export interface RequestIdOptions {
  /** Header (or message header) the id is read from and echoed in. Default `'x-request-id'`. */
  header?: string;
  /**
   * Reuse a valid incoming id. Default: yes for microservice messages and jobs (sent by your
   * own services), no for HTTP requests: reading an HTTP header makes Bun build the request's
   * headers (about 8% of a minimal route's throughput), and at an edge clients shouldn't pick
   * the id. Set true behind a proxy or gateway that assigns ids.
   */
  trustIncoming?: boolean;
  /** Whether an incoming id is acceptable. Default: 1 to 128 of `A-Z a-z 0-9 - _ . : / + = @ ~`. */
  validate?: (id: string) => boolean;
  /** New ids. Default: time-ordered UUIDv7s, made cheaper than `Bun.randomUUIDv7()` per request. */
  generate?: () => string;
  /** Send the id back on HTTP responses (an `x-request-id` header). Default false. */
  echo?: boolean;
}
