import { nextOf, runInCall, isThenable } from '@bunavel/core/internal';
import { Context } from '../context';
import { HttpException } from '../exceptions/http.exception';
import type { MiddlewareFunction } from '../middleware/middleware.interface';
import { withValidation } from '../pipes/validation.pipe';
import { withResponseSchema } from '../serialize/with-response-schema';
import { sse } from '../sse/sse';
import type { SseSource } from '../sse/sse.interface';
import { checkContentLength } from '../upload/body-limit';
import type { BunHandler, CompileInput, Responder, Step } from './compiler.types';
import { runGuards } from './enhancer-chain';
import { createErrorHandler } from './error-handler';
import { composeMiddleware } from './middleware-chain';
import { untrackedHeld } from './held-scopes';
import { scopedStream, streaming, withScope } from './request-scope';
import { observeResponder } from './observe-route';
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

  const validated = !!(
    schemas &&
    (schemas.body || schemas.query || schemas.params || schemas.headers || schemas.files)
  );
  // Checkpoints: a request aborted while an earlier stage ran stops before the next one. A
  // route with no stages calls its handler synchronously: nothing to check.
  // The client's own signal is read there only under @CancelOnDisconnect() (see
  // Context._checkpoint): otherwise Bun would build it for every such request.
  const client = input.cancelOnDisconnect === true;

  if (validated || interceptors.length > 0 || guards.length > 0 || input.middleware) {
    run = checkpoint(run, client);
  }

  if (validated) run = checkpoint(withValidation(schemas!, run), client);

  // An error from work an abort left running: an HttpException is an answer nobody waits
  // for any more, not a bug.
  const onLate = (error: unknown, ctx: Context) => {
    if (!(error instanceof HttpException)) input.onUnhandled(error, ctx);
  };

  for (let i = interceptors.length - 1; i >= 0; i--) {
    const interceptor = interceptors[i]!;
    const inner = run;
    const watchClient = i === 0 && input.cancelOnDisconnect === true;

    run = (ctx) => {
      ctx._checkpoint(client);

      return interceptor.intercept(ctx, nextOf(ctx, inner, watchClient, onLate));
    };
  }

  if (guards.length > 0) {
    const inner = run;

    run = (ctx) => runGuards(guards, 0, ctx, inner, client);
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
  const toFinal: (value: unknown, ctx: Context) => Response = sseOptions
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
  const response = schemas?.response;
  const where = `${info.controller.name}.${info.handler}`;

  if (response && sseOptions)
    throw new Error(
      `${where}: an @Sse() route streams events, so a response schema can't apply to it`,
    );

  // After every interceptor, so the schema sees (and documents) exactly what is sent, and a
  // status an interceptor sets picks the schema. A route without one pays nothing here.
  const finish = response ? withResponseSchema(response, where, toFinal, handleError) : toFinal;

  // toResponse can throw (e.g. a BigInt in JSON); route that to filters like the sync path
  // does, without an extra .catch promise per request.
  const later = (out: Promise<unknown>, ctx: Context): Promise<Response> =>
    out.then(
      (value) => {
        try {
          return finish(value, ctx);
        } catch (error) {
          return handleError(error, ctx);
        }
      },
      (error: unknown) => handleError(error, ctx),
    );

  const respond = (ctx: Context): Response | Promise<Response> => {
    try {
      const out = pipeline(ctx);

      if (out instanceof Promise) return later(out, ctx);

      // Any other thenable (a query builder, a PromiseLike reply) is awaited, not serialized;
      // a Response skips the check.
      if (!(out instanceof Response) && isThenable(out)) return later(Promise.resolve(out), ctx);

      return finish(out, ctx);
    } catch (error) {
      return handleError(error, ctx);
    }
  };

  const middleware = input.middleware;
  // Outermost, around middleware: an observed request starts before it and ends with the
  // response it sends.
  const observed = (r: Responder): Responder => observeResponder(r, input.instrumentation);

  if (input.scoped) return scopedEntry(input, respond, handleError, observed);

  // No scope to end: the app's close() still waits for work an abort leaves running.
  if (input.held) untrackedHeld.set(info, input.held);

  if (typeof middleware === 'function') {
    const chains = new WeakMap<MiddlewareFunction[], Responder>();
    const bare = observed(respond);

    return (req, server) => {
      const fns = middleware(req);

      if (fns === null) {
        return input.onMismatch
          ? input.onMismatch(req, server)
          : Response.json({ statusCode: 404, message: 'Not Found' }, { status: 404 });
      }

      const ctx = new Context(req, server, info);

      if (fns.length === 0) return runInCall(ctx, bare);

      let chain = chains.get(fns);

      if (!chain) chains.set(fns, (chain = observed(composeMiddleware(fns, respond, handleError))));

      return runInCall(ctx, chain);
    };
  }

  if (middleware?.length) {
    const chain = observed(composeMiddleware(middleware, respond, handleError));

    return (req, server) => runInCall(new Context(req, server, info), chain);
  }

  const bare = observed(respond);

  return (req, server) => runInCall(new Context(req, server, info), bare);
}

/** A checkpoint before `next`: an aborted request stops there with the abort's reason. */
function checkpoint(next: Step, client: boolean): Step {
  return (ctx) => {
    ctx._checkpoint(client);

    return next(ctx);
  };
}

/** compileRoute's entry for routes that use request-scoped providers. */
function scopedEntry(
  input: CompileInput,
  respond: Responder,
  handleError: (error: unknown, ctx: Context) => Response | Promise<Response>,
  observed: (r: Responder) => Responder,
): BunHandler {
  const { info, middleware } = input;

  if (typeof middleware === 'function') {
    const scopedRespond = observed((ctx: Context) => withScope(ctx, respond, input.held));
    // Per selection: its middleware chain, in a RequestScope.
    const chains = new WeakMap<MiddlewareFunction[], Responder>();

    return (req, server) => {
      const fns = middleware(req);

      if (fns === null) {
        return input.onMismatch
          ? input.onMismatch(req, server)
          : Response.json({ statusCode: 404, message: 'Not Found' }, { status: 404 });
      }

      const ctx = new Context(req, server, info);

      if (fns.length === 0) return runInCall(ctx, scopedRespond);

      let chain = chains.get(fns);

      if (!chain) {
        const composed = composeMiddleware(fns, respond, handleError);

        chains.set(fns, (chain = observed((c) => withScope(c, composed, input.held))));
      }

      return runInCall(ctx, chain);
    };
  }

  const run = middleware?.length ? composeMiddleware(middleware, respond, handleError) : respond;
  const scoped = observed((ctx: Context) => withScope(ctx, run, input.held));

  return (req, server) => runInCall(new Context(req, server, info), scoped);
}
