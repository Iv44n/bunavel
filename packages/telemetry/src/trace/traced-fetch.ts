import {
  clientFetchCall,
  currentObservedCall,
  Instrumentation,
  setClientFetchAdopter,
  type ObservedCall,
} from '@bunavel/core/internal';
import { GenAiCall } from '../gen-ai/gen-ai-call';
import { genAiFor } from '../gen-ai/match-endpoint';
import { Span } from './span';

/**
 * A fetch another package observes (bunavel/http-client's attempt) that is an LLM call: its
 * span takes the GenAI name and attributes, and ends once the response is complete, as a
 * `trace.fetch()` span does. Other fetches are left to the package.
 */
function adoptGenAi(
  call: ObservedCall,
  url: URL,
  init: RequestInit,
  send: () => Promise<Response>,
): Promise<Response> | undefined {
  const method = (init.method ?? 'GET').toUpperCase();
  const genAi = genAiCallOf(call.instrumentation, call, method, url, url.href, init);

  if (!genAi) return undefined;

  return send().then(
    (res) => {
      try {
        return genAi.respond(res, call);
      } catch {
        call.end({ status: res.status });

        return res;
      }
    },
    (error: unknown) => {
      call.end({ error });
      throw error;
    },
  );
}

setClientFetchAdopter(adoptGenAi);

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
 *
 * A call to a known LLM endpoint is named after its operation and model (`chat gpt-4o`) and
 * carries GenAI attributes read from the request and the response; it ends once the response
 * is complete (a stream when it ends, is cancelled or fails).
 */
export function tracedFetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const current = currentObservedCall();

  // The very fetch a package already observes as the current call (bunavel/http-client's
  // attempt: its span, its trace context, its GenAI attributes through adoptGenAi()): not a
  // second span. Any other fetch made inside that call gets its own.
  if (current !== undefined && clientFetchCall(init) === current) return realFetch(input, init);

  const instrumentation = current?.instrumentation ?? Instrumentation.latest;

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

  const genAi = genAiCallOf(instrumentation, call, method, url, input, init);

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
      if (genAi) {
        try {
          return genAi.respond(res, call);
        } catch {
          // Falls back to a plain client call.
        }
      }

      call.end({ status: res.status });

      return res;
    },
    (error: unknown) => {
      call.end({ error });
      throw error;
    },
  );
}

/**
 * The call's GenAI side, if it is an LLM call and something will read it: a recording span,
 * or metrics on fetch() calls. Its name and request attributes are set on the call now,
 * after it began: that needs the sampling decision, so a sampler decides on the name `POST`
 * (a bunavel Sampler sees only the name and kind; an SDK sampler behind the OpenTelemetry API
 * bridge also sees `url.full` and `server.address`), never on `gen_ai.*` attributes.
 */
function genAiCallOf(
  instrumentation: Instrumentation,
  call: ObservedCall,
  method: string,
  url: URL | undefined,
  input: string | URL | Request,
  init: RequestInit | undefined,
): GenAiCall | undefined {
  const registration = genAiFor(instrumentation);

  if (!registration) return undefined;

  const recording = call.span instanceof Span && call.span.isRecording();

  if (!recording && !registration.metrics) return undefined;

  try {
    // Content only for a span that records it: metrics alone never read it.
    const genAi = GenAiCall.of(registration.genAi, method, url, input, init, recording);

    if (!genAi) return undefined;

    call.name = genAi.spanName;

    for (const [key, value] of Object.entries(genAi.startAttributes()))
      if (value !== undefined) call.setAttribute(key, value);

    return genAi;
  } catch {
    return undefined;
  }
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
