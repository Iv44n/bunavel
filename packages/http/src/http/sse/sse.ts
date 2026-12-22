import { currentCall, runInCall, type CallScope } from '@bunavel/core/internal';
import { isAsyncIterable } from '../../utils/is-async-iterable';
import { isIterable } from '../../utils/is-iterable';
import type { RequestContext } from '../interfaces/ctx.interface';
import { formatSse, retryValue } from './format-sse';
import type { SseOptions, SseSource } from './sse.interface';

const DEFAULT_KEEP_ALIVE = 15_000;
const MAX_TIMER = 2 ** 31 - 1;

type SseContext = Pick<RequestContext, 'req' | 'server' | '_status' | '_headers'> &
  Partial<Pick<RequestContext, '_call'>> & {
    /** The request's signal (Context.signal): the stream also stops when the request aborts. */
    readonly signal?: AbortSignal;
  };

/**
 * Streams `source` as Server-Sent Events from any route. `@Sse()` routes do this for you.
 *
 *   @Get('/events') events(ctx: Ctx<'/events'>) { return sse(ctx, this.feed(ctx.signal)); }
 *
 * Turns off Bun's idle timeout for this request, sends a comment (or the `retry:` line) straight
 * away (Bun sends the headers with the first bytes), keep-alive comments while quiet, and stops
 * the source when the client disconnects (its `finally` runs; `ctx.signal` aborts). Status and
 * headers set on `ctx` apply.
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

  // Bun pulls the body outside the request's call: the source's steps run in it again.
  const call = currentCall();
  const signal = ctx.signal ?? ctx.req.signal;
  // Read after ctx.signal, which builds it: a consumer leaving in-process aborts ctx.signal too.
  const abort = ctx._call;
  const stream = frames(source, signal, first, keepAlive, onError, call, abort);

  return new Response(stream, { status: ctx._status || 200, headers });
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
const KEEP_ALIVE = ': keep-alive\n\n';

type Wake =
  | typeof TICK
  | typeof ABORT
  | { readonly result: IteratorResult<unknown> }
  | { readonly flushed: PromiseLike<unknown> }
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

/**
 * The body, as a direct stream: when the consumer leaves (Bun on disconnect, or a reader's
 * `cancel()` in-process) its `cancel()` wakes the loop at once, wherever it is waiting.
 */
function frames(
  source: SseSource,
  signal: AbortSignal,
  first: string,
  keepAlive: number | false,
  onError: (error: unknown) => void,
  call: CallScope | undefined,
  abortCall: { abort(reason: unknown): void } | undefined,
): ReadableStream {
  let iterator: AsyncIterator<unknown> | Iterator<unknown> | undefined;
  let finished = false;
  let aborted = false;
  let closed = false;
  let started = false;
  /** The consumer left (cancel()): nothing to close. An abort alone still ends the stream. */
  let cancelled = false;
  // One waiter at a time. The source, the abort listener, the keep-alive timer and cancel()
  // all wake it through this slot: nothing waits on a promise that lives as long as the
  // connection, so per-event reactions (and the results they hold) don't pile up on it.
  let waiter: ((wake: Wake) => void) | undefined;
  let ready: Wake | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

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

  const waitFor = (resolve: (wake: Wake) => void) => {
    waiter = resolve;
    timer?.refresh();
  };

  // Runs once: when the stream ends, fails, or the consumer leaves.
  const close = () => {
    if (closed) return;

    closed = true;
    clearTimeout(timer);
    signal.removeEventListener('abort', onAbort);

    // The consumer left before the first read: the source never started, close it as HEAD does.
    // (Started without an iterator: asking the source for one threw, and was reported.)
    if (iterator === undefined) return started ? undefined : closeSource(source, onError);

    if (finished) return;

    // Stop the source so its finally runs. A source parked in an await stops once that
    // settles: pass ctx.signal to it.
    const it = iterator;
    const stop = () => it.return?.();

    try {
      void Promise.resolve(call ? runInCall(call, stop) : stop()).catch(onError);
    } catch (error) {
      onError(error);
    }
  };

  const pump = async (
    controller: ReadableStreamDirectController,
    it: AsyncIterator<unknown> | Iterator<unknown>,
  ) => {
    // write() returns a promise only while the destination is backed up: wait for it then.
    const write = (text: string): PromiseLike<unknown> | undefined => {
      const pending: unknown = text === '' ? 0 : controller.write(text);

      return typeof pending === 'number' ? undefined : (pending as PromiseLike<unknown>);
    };

    const step = () => {
      try {
        Promise.resolve(it.next()).then(onResult, onFailure);
      } catch (error) {
        onFailure(error);
      }
    };

    const onFailure = (error: unknown) => deliver({ error });

    // While the loop is parked, events are written here: waking it costs a promise and an await each.
    const onResult = (result: IteratorResult<unknown>) => {
      try {
        if (waiter === undefined || aborted || result.done) return deliver({ result });

        const flushed = write(formatSse(result.value));

        if (aborted) return void flushed?.then(undefined, onError);

        if (flushed) return deliver({ flushed });
      } catch (error) {
        return onFailure(error);
      }

      timer?.refresh();
      step();
    };

    let flushed = write(first);
    let wake: Wake | undefined;

    for (;;) {
      if (flushed) await flushed;

      if (aborted) return; // set by the abort listener or cancel()

      if (wake !== TICK) step();

      wake = ready ?? (await new Promise<Wake>(waitFor));
      ready = undefined;

      if (wake === ABORT || aborted) return;

      if (wake === TICK) flushed = write(KEEP_ALIVE);
      else if ('error' in wake) throw wake.error;
      else if ('flushed' in wake) flushed = wake.flushed;
      else if (wake.result.done) {
        finished = true;

        return;
      } else flushed = write(formatSse(wake.result.value));
    }
  };

  // Bun calls this once it starts reading the body, so a dropped response never starts the source.
  const run = async (controller: ReadableStreamDirectController) => {
    // One loop per stream, whatever calls pull() again.
    if (closed || started) return;

    started = true;

    if (signal.aborted) aborted = true;
    else signal.addEventListener('abort', onAbort, { once: true });

    // One timer for the whole stream, re-armed at every wait.
    if (keepAlive !== false) timer = setTimeout(() => deliver(TICK), keepAlive);

    try {
      const it = (iterator = iteratorOf(source));

      await (call ? runInCall(call, () => pump(controller, it)) : pump(controller, it));
    } catch (error) {
      // The status line is long gone: report it (HttpExceptions too, nothing else would) and end
      // the stream; an EventSource reconnects.
      onError(error);
    } finally {
      close();

      // A reader (compression, app.handle()) gets its end, after an abort too.
      if (!cancelled) {
        try {
          controller.close();
        } catch {
          // The destination went away first (a disconnect whose cancel() hasn't run yet).
        }
      }
    }
  };

  return new ReadableStream({
    type: 'direct',
    pull: run,
    cancel(reason) {
      // A consumer leaving in-process aborts no request signal: abort ctx.signal (a source
      // parked on it wakes, as on a real disconnect), wake the loop, and stop the source.
      cancelled = true;
      abortCall?.abort(reason ?? new DOMException('The connection was closed.', 'AbortError'));
      onAbort();
      close();
    },
  });
}
