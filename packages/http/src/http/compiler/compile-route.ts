import { Context } from '../context';
import type { MiddlewareFunction } from '../middleware/middleware.interface';
import { withValidation } from '../pipes/validation.pipe';
import { sse } from '../sse/sse';
import type { SseSource } from '../sse/sse.interface';
import { checkContentLength } from '../upload/body-limit';
import type { BunHandler, CompileInput, Responder, Step } from './compiler.types';
import { runGuards } from './enhancer-chain';
import { createErrorHandler } from './error-handler';
import { composeMiddleware } from './middleware-chain';
import { scopedStream, streaming, withScope } from './request-scope';
import { toResponse } from './response';

/**
 * Builds one flat function per route at boot. Stages that a route doesn't use
 * are absent entirely (not skipped at runtime), and if every stage is
 * synchronous, the request completes without allocating a single Promise.
 */
export function compileRoute(input: CompileInput): BunHandler {
  const { info, schemas, guards, interceptors } = input;

  let run: Step = input.handler;
  if (input.sse) {
    // Bun serves HEAD with the GET handler: answer with the headers only, without starting a
    // source nobody will read (an events.on() iterator would never be closed).
    const handler = run;
    run = (ctx) => (ctx.req.method === 'HEAD' ? [] : handler(ctx));
  }
  if (
    schemas &&
    (schemas.body || schemas.query || schemas.params || schemas.headers || schemas.files)
  ) {
    run = withValidation(schemas, run);
  }
  for (let i = interceptors.length - 1; i >= 0; i--) {
    const interceptor = interceptors[i]!;
    const inner = run;
    run = (ctx) => interceptor.intercept(ctx, async () => inner(ctx));
  }
  if (guards.length > 0) {
    const inner = run;
    run = (ctx) => runGuards(guards, 0, ctx, inner);
  }
  const limit = info.maxBodySize;
  if (limit !== undefined) {
    // Before guards and the handler, so a handler reading ctx.req directly is covered too
    // (for a declared Content-Length; chunked bodies are counted by ctx.readBody()/formData()).
    const inner = run;
    run = (ctx) => {
      checkContentLength(ctx.req, limit);
      return inner(ctx);
    };
  }

  const handleError = createErrorHandler(input.filters, input.onUnhandled, input.mappers);
  const pipeline = run;
  const sseOptions = input.sse;
  // A Response (from a guard-less early return or an interceptor) passes through unchanged.
  const finish: (value: unknown, ctx: Context) => Response = sseOptions
    ? input.scoped
      ? (value, ctx) => {
          if (value instanceof Response) return value;
          const stream = scopedStream(value, ctx);
          const res = sse(ctx, stream.source, sseOptions, (e) => input.onUnhandled(e, ctx));
          // Only now does the stream own the scope; withScope checks it's this response.
          if (stream.owns) streaming.set(ctx._scope!, res);
          return res;
        }
      : (value, ctx) =>
          value instanceof Response
            ? value
            : sse(ctx, value as SseSource, sseOptions, (e) => input.onUnhandled(e, ctx))
    : toResponse;

  const respond = (ctx: Context): Response | Promise<Response> => {
    try {
      const out = pipeline(ctx);
      if (out instanceof Promise) {
        // toResponse can throw (e.g. a BigInt in JSON); route that to filters like the
        // sync path does, without an extra .catch promise per request.
        return out.then(
          (value) => {
            try {
              return finish(value, ctx);
            } catch (error) {
              return handleError(error, ctx);
            }
          },
          (error: unknown) => handleError(error, ctx),
        );
      }
      return finish(out, ctx);
    } catch (error) {
      return handleError(error, ctx);
    }
  };

  const middleware = input.middleware;
  if (input.scoped) return scopedEntry(input, respond, handleError);
  if (typeof middleware === 'function') {
    const chains = new WeakMap<MiddlewareFunction[], Responder>();
    return (req, server) => {
      const fns = middleware(req);
      if (fns === null) {
        return input.onMismatch
          ? input.onMismatch(req, server)
          : Response.json({ statusCode: 404, message: 'Not Found' }, { status: 404 });
      }
      const ctx = new Context(req, server, info);
      if (fns.length === 0) return respond(ctx);
      let chain = chains.get(fns);
      if (!chain) chains.set(fns, (chain = composeMiddleware(fns, respond, handleError)));
      return chain(ctx);
    };
  }
  if (middleware?.length) {
    const chain = composeMiddleware(middleware, respond, handleError);
    return (req, server) => chain(new Context(req, server, info));
  }
  return (req, server) => respond(new Context(req, server, info));
}

/** compileRoute's entry for routes that use request-scoped providers. */
function scopedEntry(
  input: CompileInput,
  respond: Responder,
  handleError: (error: unknown, ctx: Context) => Response | Promise<Response>,
): BunHandler {
  const { info, middleware } = input;
  if (typeof middleware === 'function') {
    const chains = new WeakMap<MiddlewareFunction[], Responder>();
    return (req, server) => {
      const fns = middleware(req);
      if (fns === null) {
        return input.onMismatch
          ? input.onMismatch(req, server)
          : Response.json({ statusCode: 404, message: 'Not Found' }, { status: 404 });
      }
      const ctx = new Context(req, server, info);
      if (fns.length === 0) return withScope(ctx, respond);
      let chain = chains.get(fns);
      if (!chain) chains.set(fns, (chain = composeMiddleware(fns, respond, handleError)));
      return withScope(ctx, chain);
    };
  }
  const run = middleware?.length ? composeMiddleware(middleware, respond, handleError) : respond;
  return (req, server) => withScope(new Context(req, server, info), run);
}
