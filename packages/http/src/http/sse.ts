import type { RequestContext } from './types';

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

const DEFAULT_KEEP_ALIVE = 15_000;
const MAX_TIMER = 2 ** 31 - 1;
const LINE_BREAK = /\r\n|\r|\n/;

/** Frames one message as `text/event-stream` text, ending with the blank line. */
export function formatSse(message: unknown): string {
  if (typeof message === 'string') return `${dataLines(message)}\n`;
  if (message === undefined) return '';
  if (!isMessage(message)) return `${dataLines(stringify(message))}\n`;
  const { data, event, type, id, retry, comment } = message as SseMessage;
  let out = '';
  if (comment !== undefined)
    for (const line of String(comment).split(LINE_BREAK)) out += `: ${line}\n`;
  const name = event ?? type;
  if (name !== undefined) out += `event: ${field(name, 'event')}\n`;
  if (id !== undefined) out += `id: ${field(String(id), 'id')}\n`;
  if (retry !== undefined) out += `retry: ${retryValue(retry)}\n`;
  if (data !== undefined) out += dataLines(typeof data === 'string' ? data : stringify(data));
  return `${out}\n`;
}

const MESSAGE_KEYS = new Set(['data', 'event', 'type', 'id', 'retry', 'comment']);

/**
 * A message is an object with a `data` key (Nest's rule), or whose keys are all message
 * fields (`{ retry: 1000 }`, `{ comment: 'x' }`, `{ event: 'done' }`). Anything else is data.
 */
function isMessage(value: unknown): value is SseMessage {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  if ('data' in value) return true;
  const keys = Object.keys(value);
  return keys.length > 0 && keys.every((k) => MESSAGE_KEYS.has(k));
}

function dataLines(text: string): string {
  let out = '';
  for (const line of text.split(LINE_BREAK)) out += `data: ${line}\n`;
  return out;
}

function stringify(value: unknown): string {
  const json = JSON.stringify(value);
  if (json === undefined) throw new TypeError(`SSE: ${typeof value} values can't be sent as data`);
  return json;
}

/** Event names and ids are single lines: a line break would let data forge other fields. */
function field(value: string, name: string): string {
  if (LINE_BREAK.test(value) || value.includes('\0'))
    throw new TypeError(`SSE: the ${name} must not contain line breaks or NUL`);
  return value;
}

function retryValue(retry: number): number {
  if (!Number.isInteger(retry) || retry < 0)
    throw new TypeError('SSE: retry must be a non-negative integer (milliseconds)');
  return retry;
}

const isAsyncIterable = (value: unknown): value is AsyncIterable<unknown> =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as { [Symbol.asyncIterator]?: unknown })[Symbol.asyncIterator] === 'function';

const isIterable = (value: unknown): value is Iterable<unknown> =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as { [Symbol.iterator]?: unknown })[Symbol.iterator] === 'function';

type SseContext = Pick<RequestContext, 'req' | 'server' | '_status' | '_headers'>;

/**
 * Streams `source` as Server-Sent Events from any route. `@Sse()` routes do this for you.
 *
 *   @Get('/events') events(ctx: Ctx<'/events'>) { return sse(ctx, this.feed(ctx.signal)); }
 *
 * Turns off Bun's idle timeout for this request, sends a comment straight away (Bun sends
 * the headers with the first bytes), keep-alive comments while quiet, and stops the source
 * when the client disconnects (its `finally` runs). Status and headers set on `ctx` apply.
 */
export function sse(
  ctx: SseContext,
  source: SseSource,
  options: SseOptions = {},
  onError: (error: unknown) => void = (error) =>
    console.error('[bunavel] Error in SSE stream:', error),
): Response {
  if (!isAsyncIterable(source) && (!isIterable(source) || typeof source === 'string')) {
    throw new TypeError('SSE handlers must return an async iterable, such as an async generator');
  }
  const keepAlive = checkSseOptions(options);
  const first = options.retry === undefined ? ':\n\n' : `retry: ${options.retry}\n\n`;
  // The stream outlives Bun's idle timeout (10 s by default) between events.
  ctx.server.timeout(ctx.req, 0);
  const headers = new Headers({
    'content-type': 'text/event-stream',
    'cache-control': 'no-cache',
    // nginx buffers proxied responses unless told not to.
    'x-accel-buffering': 'no',
  });
  if (ctx._headers) for (const [k, v] of ctx._headers) headers.set(k, v);
  if (ctx.req.method === 'HEAD') {
    // Nobody will read the body: close the source now (an events.on() iterator holds listeners).
    closeSource(source, onError);
    return new Response(null, { status: ctx._status || 200, headers });
  }
  return new Response(frames(source, ctx.req.signal, first, keepAlive, onError), {
    status: ctx._status || 200,
    headers,
  });
}

/** Throws on invalid options (so @Sse() fails at boot); returns the keep-alive interval. */
export function checkSseOptions(options: SseOptions): number | false {
  const keepAlive = options.keepAlive ?? DEFAULT_KEEP_ALIVE;
  // setTimeout clamps delays above 2^31-1 ms to ~1 ms, which would flood the stream.
  if (keepAlive !== false && !(keepAlive > 0 && keepAlive <= MAX_TIMER))
    throw new TypeError(`SSE: keepAlive must be between 1 and ${MAX_TIMER} milliseconds, or false`);
  if (options.retry !== undefined) retryValue(options.retry);
  return keepAlive;
}

const TICK = Symbol('tick');
const ABORT = Symbol('abort');

type Wake =
  | typeof TICK
  | typeof ABORT
  | { readonly result: IteratorResult<unknown> }
  | { readonly error: unknown };

const iteratorOf = (source: SseSource): AsyncIterator<unknown> | Iterator<unknown> =>
  isAsyncIterable(source) ? source[Symbol.asyncIterator]() : source[Symbol.iterator]();

/** Closes a source that will never be read, so its `finally` (or listener cleanup) runs. */
function closeSource(source: SseSource, onError: (error: unknown) => void): void {
  try {
    void Promise.resolve(iteratorOf(source).return?.()).catch(onError);
  } catch (error) {
    onError(error);
  }
}

async function* frames(
  source: SseSource,
  signal: AbortSignal,
  first: string,
  keepAlive: number | false,
  onError: (error: unknown) => void,
): AsyncGenerator<string> {
  // Nothing below runs until Bun starts reading the body, so a dropped response never
  // starts the source.
  const iterator = iteratorOf(source);
  let finished = false;
  let aborted = false;
  // One waiter at a time. The source, the abort listener and the keep-alive timer all wake it
  // through this slot: nothing waits on a promise that lives as long as the connection, so
  // per-event reactions (and the results they hold) don't pile up on it.
  let waiter: ((wake: Wake) => void) | undefined;
  let ready: Wake | undefined;
  const deliver = (wake: Wake) => {
    const resolve = waiter;
    if (resolve) {
      waiter = undefined;
      resolve(wake);
    } else if (wake !== TICK && wake !== ABORT) ready = wake;
  };
  const onAbort = () => {
    aborted = true;
    deliver(ABORT);
  };
  if (signal.aborted) aborted = true;
  else signal.addEventListener('abort', onAbort, { once: true });
  // One timer for the whole stream, re-armed at every wait.
  const timer = keepAlive === false ? undefined : setTimeout(() => deliver(TICK), keepAlive);
  const waitFor = (resolve: (wake: Wake) => void) => {
    waiter = resolve;
    timer?.refresh();
  };
  try {
    yield first;
    for (;;) {
      if (aborted) return; // set by the abort listener
      ready = undefined;
      Promise.resolve(iterator.next()).then(
        (result) => deliver({ result }),
        (error: unknown) => deliver({ error }),
      );
      let result: IteratorResult<unknown> | undefined;
      while (result === undefined) {
        const wake = ready ?? (await new Promise<Wake>(waitFor));
        ready = undefined;
        if (wake === ABORT || aborted) return;
        if (wake === TICK) yield ': keep-alive\n\n';
        else if ('error' in wake) throw wake.error;
        else result = wake.result;
      }
      if (result.done) {
        finished = true;
        return;
      }
      const frame = formatSse(result.value);
      if (frame !== '') yield frame;
    }
  } catch (error) {
    // The status line is long gone: report it (HttpExceptions too, nothing else would) and end
    // the stream; an EventSource reconnects.
    onError(error);
  } finally {
    clearTimeout(timer);
    waiter = undefined;
    signal.removeEventListener('abort', onAbort);
    // On disconnect (Bun calls our return(), or the signal fired) stop the source so its
    // finally runs. A source parked in an await stops once that settles: pass ctx.signal to it.
    if (!finished) void Promise.resolve(iterator.return?.()).catch(onError);
  }
}
