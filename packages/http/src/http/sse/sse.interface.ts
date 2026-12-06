/**
 * One server-sent event (Nest's `MessageEvent`). A yielded object is read as an event only
 * when it has a `data` key; any other value is the data itself (strings as-is, the rest as JSON).
 */
export interface SseMessage {
  /** Strings are sent as-is (one `data:` line per line); anything else as JSON. */
  data?: unknown;
  /** The event name (`event:`): an `EventSource` delivers it to `addEventListener(name)`. */
  event?: string;
  /** Nest's spelling of `event`. */
  type?: string;
  /** Sent back by a reconnecting `EventSource` as the `Last-Event-ID` header. */
  id?: string | number;
  /** Reconnection delay for the client, in milliseconds. */
  retry?: number;
  /** A comment line (`: ...`), ignored by clients. */
  comment?: string;
}

/** What an `@Sse()` handler returns: an async generator, any (async) iterable, or a promise of one. */
export type SseSource = AsyncIterable<unknown> | Iterable<unknown>;

export interface SseOptions {
  /**
   * Milliseconds of silence after which a `: keep-alive` comment is sent, so proxies and
   * clients don't drop a quiet stream. Default 15000; `false` disables.
   */
  keepAlive?: number | false;
  /** Sent first as `retry:`, the client's reconnection delay in milliseconds. */
  retry?: number;
}
