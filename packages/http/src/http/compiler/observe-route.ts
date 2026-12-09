import { type Instrumentation, type ObservedCall, probeResponse } from '@bunavel/core/internal';
import type { Server } from 'bun';
import type { Context } from '../context';
import type { BunHandler, Responder } from './compiler.types';

let lastServer: unknown;
let lastScheme = 'http';

/** The server's protocol, read once per server (a native getter, on every request otherwise). */
function schemeOf(server: Server<unknown> | undefined): string {
  if (server !== lastServer) {
    lastServer = server;
    lastScheme = (server as { protocol?: string } | undefined)?.protocol ?? 'http';
  }
  return lastScheme;
}

/**
 * Starts observing a request. Nothing here reads the request's headers or URL: Bun builds
 * them on first access, which costs more than the rest of the observation. Observers that
 * need them read them through the call's carrier and `httpDetails()`.
 */
function begin(
  instrumentation: Instrumentation,
  req: Request,
  server: Server<unknown> | undefined,
  route: string,
): ObservedCall | undefined {
  const method = req.method;
  return instrumentation.begin({
    kind: 'server',
    op: 'http',
    // A request starts from its own headers, never from the call app.listen() ran in.
    root: true,
    // The route; a tracer names its span `GET /users/:id`. Headers are read through the
    // call's carrier, made from the request on first use.
    name: route === '*' ? method : route,
    request: req,
    attributes: {
      'http.request.method': method,
      'http.route': route === '*' ? undefined : route,
      // The server's own protocol: no need to build the request URL for it.
      'url.scheme': schemeOf(server),
    },
  });
}

/** Ends the call with the response: its status and the headers observers asked for. */
function finish(call: ObservedCall, res: Response | undefined): Response | undefined {
  if (res === undefined) {
    // A WebSocket upgrade: Bun answers 101 itself.
    call.end({ status: 101 });
    return res;
  }
  const extra = call.responseHeaders;
  if (extra) {
    try {
      res = withHeaders(res, extra);
    } catch {
      // A Response no copy can be made of (an unusual status): sent as is, the call still ends.
    }
  }
  call.end({ status: res.status, response: res });
  return res;
}

function failed(call: ObservedCall, error: unknown): never {
  call.end({ error, status: 500 });
  throw error;
}

function settle<T extends Response | undefined>(
  call: ObservedCall,
  out: T | Promise<T>,
): T | Promise<T> {
  return out instanceof Promise
    ? out.then(
        (r) => finish(call, r) as T,
        (e: unknown) => failed(call, e),
      )
    : (finish(call, out) as T);
}

/**
 * A compiled route's responder, observed when the app has observers (a logger, a tracer):
 * the call is named by the route template, rides on the Context (no AsyncLocalStorage run),
 * its request id becomes `ctx.requestId`, and it ends with the response. Otherwise the
 * responder runs as is, after one property read.
 */
export function observeResponder(
  inner: Responder,
  instrumentation: Instrumentation | undefined,
): Responder {
  if (!instrumentation) return inner;
  return (ctx: Context) => {
    if (!instrumentation.active) return inner(ctx);
    const call = begin(instrumentation, ctx.req, ctx.server, ctx.route.path);
    if (!call) return inner(ctx);
    if (ctx.requestId === undefined) ctx.requestId = call.requestId;
    let out: Response | Promise<Response>;
    try {
      out = call.rideOn(ctx) ? inner(ctx) : call.run(() => inner(ctx));
    } catch (error) {
      failed(call, error);
    }
    return settle(call, out) as Response | Promise<Response>;
  };
}

/** The same for handlers that build no Context first (404s, mounts): named by `route`. */
export function observeHandler(
  inner: BunHandler,
  instrumentation: Instrumentation | undefined,
  route: string,
): BunHandler {
  if (!instrumentation) return inner;
  return (req, server) => {
    if (!instrumentation.active) return inner(req, server);
    const call = begin(instrumentation, req, server, route);
    if (!call) return inner(req, server);
    let out: ReturnType<BunHandler>;
    try {
      out = call.run(() => inner(req, server));
    } catch (error) {
      failed(call, error);
    }
    return settle(call, out);
  };
}

/**
 * The response with the headers observers asked for, set to this request's values. Never the
 * app's own Response changed: it may be returned to every request (a module-level 204) and
 * must not carry one request's id to the next.
 * - A body in memory (a string, bytes, a Blob) is cloned, which copies no bytes and keeps
 *   the type Bun derives when sending (`text/plain` for a string).
 * - A file body (`Bun.file()`, a slice of one) is passed on as a clone without the headers:
 *   Bun answers a file slice with an implicit 206 and Content-Range only while the headers
 *   are untouched, and serves files with sendfile. The id isn't echoed on such responses.
 * - A stream body moves over as is, never teed: a teed stream would keep a branch nobody
 *   reads, so a client's disconnect would never reach the stream's cancel() (cursors and
 *   handles left open). Such a Response can be sent once (create one per request).
 */
function withHeaders(res: Response, extra: Array<[string, string]>): Response {
  // Probed on a clone: reading a Response's headers (as inspecting it does) is enough for Bun
  // to drop a file slice's implicit 206, so the app's Response is left untouched.
  const { kind, probe } = probeResponse(res);
  if (kind === 'file') return res.clone() as Response;
  if (kind === 'memory') {
    try {
      for (const [k, v] of extra) probe.headers.set(k, v);
      return probe;
    } catch {
      // Immutable headers: the general copy below.
    }
  }
  // A stream (the probe's branch already let go): moved over, never teed.
  const headers = new Headers(res.headers);
  for (const [k, v] of extra) headers.set(k, v);
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}
