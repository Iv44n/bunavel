import { currentObservedCall, Instrumentation } from '@bunavel/core/internal';

/** The fetch tracedFetch() calls: the original one even when the global is patched. */
let realFetch: typeof fetch = globalThis.fetch;

/** fetch() never traced: the exporters' own requests must not make spans of their own. */
export function untracedFetch(
  input: string | URL | Request,
  init?: RequestInit,
): Promise<Response> {
  return realFetch(input, init);
}

function urlOf(input: string | URL | Request): URL | undefined {
  try {
    return new URL(input instanceof Request ? input.url : input);
  } catch {
    return undefined;
  }
}

/**
 * fetch() as a traced HTTP client call: a CLIENT span (`GET`, with `url.full` minus any
 * credentials and query, `server.address`, `http.response.status_code`) and `traceparent`,
 * `tracestate` and the request id sent. Outside a TelemetryModule app it is plain fetch().
 */
export function tracedFetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const instrumentation = currentObservedCall()?.instrumentation ?? Instrumentation.latest;

  if (!instrumentation?.active) return realFetch(input, init);

  const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
  const url = urlOf(input);
  const call = instrumentation.begin({
    kind: 'client',
    op: 'fetch',
    name: method,
    attributes: {
      'http.request.method': method,
      'url.full': url ? `${url.protocol}//${url.host}${url.pathname}` : undefined,
      'server.address': url?.hostname,
      'server.port': url ? Number(url.port || (url.protocol === 'https:' ? 443 : 80)) : undefined,
    },
  });

  if (!call) return realFetch(input, init);

  let out: Promise<Response>;

  try {
    // Headers fetch() would refuse (an invalid name or value) throw here: like fetch(), the
    // call rejects, and the call ends with the error.
    const headers = new Headers(
      init?.headers ?? (input instanceof Request ? input.headers : undefined),
    );

    instrumentation.inject((k, v) => headers.set(k, v), call);
    out = call.run(() => realFetch(input, { ...init, headers }));
  } catch (error) {
    call.end({ error });

    return Promise.reject(error);
  }

  return out.then(
    (res) => {
      call.end({ status: res.status });

      return res;
    },
    (error: unknown) => {
      call.end({ error });
      throw error;
    },
  );
}

let patched = 0;

/**
 * Replaces globalThis.fetch with tracedFetch until the returned function is called (opt-in:
 * `instrument: { fetch: 'global' }`). Nested patches are counted; the last restore wins.
 */
export function patchGlobalFetch(): () => void {
  if (patched++ === 0) {
    realFetch = globalThis.fetch;
    globalThis.fetch = Object.assign(tracedFetch, {
      preconnect: realFetch.preconnect,
    }) as typeof fetch;
  }

  let restored = false;

  return () => {
    if (restored) return;

    restored = true;

    if (--patched === 0) globalThis.fetch = realFetch;
  };
}
