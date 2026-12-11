import { currentCall, runInCall, type CallScope } from '@bunavel/core/internal';
import { isAsyncIterable } from '../../utils/is-async-iterable';
import { isIterable } from '../../utils/is-iterable';
import type { RequestContext } from '../interfaces/ctx.interface';
import { formatSse, retryValue } from './format-sse';
import type { SseOptions, SseSource } from './sse.interface';

const DEFAULT_KEEP_ALIVE = 15_000;
const MAX_TIMER = 2 ** 31 - 1;

type SseContext = Pick<RequestContext, 'req' | 'server' | '_status' | '_headers'> & {
  /** The request's signal (Context.signal): the stream also stops when the request aborts. */
  readonly signal?: AbortSignal;
};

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

  // Bun pulls the body outside the request's call: the source's steps run in it again.
  const call = currentCall();
  const signal = ctx.signal ?? ctx.req.signal;

  return new Response(frames(source, signal, first, keepAlive, onError, call), {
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
  call: CallScope | undefined,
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
      Promise.resolve(call ? runInCall(call, () => iterator.next()) : iterator.next()).then(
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
    if (!finished) {
      const stop = () => iterator.return?.();

      void Promise.resolve(call ? runInCall(call, stop) : stop()).catch(onError);
    }
  }
}
