import {
  adoptClientFetch,
  markClientFetch,
  type Instrumentation,
  type ObservedCall,
} from '@bunavel/core/internal';
import { runHook } from './interceptor-failure';
import type { OutgoingRequest } from './interfaces/outgoing-request.interface';
import type { PreparedRequest } from './interfaces/prepared-request.interface';
import { attemptError } from './utils/attempt-error';
import { attemptSignal } from './utils/attempt-signal';
import { beginClientSpan } from './utils/begin-client-span';
import { isReplayableBody } from './utils/is-replayable-body';
import { safeUrl } from './utils/safe-url';

/** An attempt that got a response, its body not read yet. */
export interface SentAttempt {
  response: Response;
  outgoing: OutgoingRequest;
  /** The attempt's timeout, still running: it covers reading the body too. */
  timeout: AbortSignal | undefined;
}

/** What the attempts of one request share. */
export interface AttemptState {
  /** The last attempt's request, set before anything can throw, for `onError`. */
  outgoing?: OutgoingRequest;
  /** False once an attempt sent a single-use body (an interceptor may set one): no retries. */
  replayable: boolean;
}

/**
 * Sends one attempt: interceptors' `onRequest`, a CLIENT span with the trace context
 * written into the headers (when calls are observed), the transport, then `onResponse`.
 * Throws the caller's abort reason, an HttpTimeoutError, an HttpNetworkError, or an
 * InterceptorFailure boxing what an interceptor threw.
 */
export async function sendAttempt(
  req: PreparedRequest,
  attempt: number,
  instrumentation: Instrumentation | undefined,
  state: AttemptState,
): Promise<SentAttempt> {
  const { signal, timeout } = attemptSignal(req.signal, req.timeoutMs);
  const outgoing: OutgoingRequest = {
    client: req.client,
    method: req.method,
    url: new URL(req.url),
    headers: new Headers(req.headers),
    body: req.body,
    attempt,
    signal,
  };

  state.outgoing = outgoing;
  req.signal?.throwIfAborted();

  for (const interceptor of req.interceptors)
    await runHook(() => interceptor.onRequest?.(outgoing));

  if (!isReplayableBody(outgoing.body)) state.replayable = false;

  const { method, url, headers } = outgoing;
  const call = beginClientSpan(instrumentation, method, url, attempt, headers);
  const init: BunFetchRequestInit = {
    ...req.fetchOptions,
    method,
    headers,
    body: outgoing.body,
    signal,
  };
  let response: Response;
  let adopted = false;

  try {
    response = await (call ? sendObserved(call, url, init, req) : req.transport(url.href, init));
  } catch (error) {
    const failure = attemptError(error, {
      method,
      url: safeUrl(url),
      outer: req.signal,
      timeout,
      timeoutMs: req.timeoutMs,
    });

    call?.end({ error: failure });
    throw failure;
  }

  if (call && !adopted) call.end({ status: response.status });

  try {
    for (const interceptor of req.interceptors) {
      const current = response;
      const replaced = await runHook(() => interceptor.onResponse?.(current, outgoing));

      if (replaced && replaced !== current) {
        // The replaced body is never read: release its connection (and end a tracer's watch).
        await current.body?.cancel().catch(() => {});
        response = replaced;
      }
    }
  } catch (error) {
    // A throwing onResponse leaves the body unread: release it the same way.
    await response.body?.cancel().catch(() => {});
    throw error;
  }

  return { response, outgoing, timeout };

  /**
   * Sends inside `call`. The init is marked as this call's, so a traced global fetch adds no
   * second span; a tracer that reads more of the request (an LLM call) adopts the call and
   * ends it when the response is complete.
   */
  function sendObserved(
    c: ObservedCall,
    target: URL,
    fetchInit: BunFetchRequestInit,
    r: PreparedRequest,
  ): Promise<Response> {
    markClientFetch(fetchInit, c);

    return c.run(() => {
      const send = () => r.transport(target.href, fetchInit);
      const taken = adoptClientFetch(c, target, fetchInit, send);

      adopted = taken !== undefined;

      return taken ?? send();
    });
  }
}
