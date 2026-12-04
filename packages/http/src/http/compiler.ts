import type { BunRequest, Server } from 'bun';
import type { StandardSchemaV1 } from '@bunavel/core';
import { Context, type RouteInfo } from './context';
import { getCatchTypes } from './decorators';
import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  ValidationException,
  type ValidationIssue,
} from './exceptions';
import type { CanActivate, ExceptionFilter, Interceptor, RouteSchemas } from './types';

type Step = (ctx: Context) => unknown;
export type BunHandler = (
  req: BunRequest,
  server: Server<unknown>,
) => Response | undefined | Promise<Response | undefined>;

/** Return this from a handler that has taken over the request (e.g. a WebSocket upgrade). */
export const NO_RESPONSE: unique symbol = Symbol.for('bunavel:no-response');

export interface CompileInput {
  info: RouteInfo;
  handler: Step;
  schemas: RouteSchemas | undefined;
  guards: CanActivate[];
  interceptors: Interceptor[];
  /** Most specific first: method → controller → global. */
  filters: ExceptionFilter[];
  onUnhandled: (error: unknown, ctx: Context) => void;
}

/**
 * Builds one flat function per route at boot. Stages that a route doesn't use
 * are absent entirely (not skipped at runtime), and if every stage is
 * synchronous, the request completes without allocating a single Promise.
 */
export function compileRoute(input: CompileInput): BunHandler {
  const { info, schemas, guards, interceptors } = input;

  let run: Step = input.handler;
  if (schemas && (schemas.body || schemas.query || schemas.params || schemas.headers)) {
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

  const handleError = createErrorHandler(input.filters, input.onUnhandled);
  const pipeline = run;

  return (req, server) => {
    const ctx = new Context(req, server, info);
    try {
      const out = pipeline(ctx);
      if (out instanceof Promise) {
        // toResponse can throw (e.g. a BigInt in JSON); route that to filters like the
        // sync path does, without an extra .catch promise per request.
        return out.then(
          (value) => {
            try {
              return toResponse(value, ctx);
            } catch (error) {
              return handleError(error, ctx);
            }
          },
          (error: unknown) => handleError(error, ctx),
        );
      }
      return toResponse(out, ctx);
    } catch (error) {
      return handleError(error, ctx);
    }
  };
}

function runGuards(guards: CanActivate[], start: number, ctx: Context, next: Step): unknown {
  for (let i = start; i < guards.length; i++) {
    const result = guards[i]!.canActivate(ctx);
    if (result instanceof Promise) {
      return result.then((ok) => {
        if (!ok) throw new ForbiddenException();
        return runGuards(guards, i + 1, ctx, next);
      });
    }
    if (!result) throw new ForbiddenException();
  }
  return next(ctx);
}

// ---------------------------------------------------------------- validation

type Where = ValidationIssue['in'];

function validate(schema: StandardSchemaV1, value: unknown, where: Where): unknown {
  const result = schema['~standard'].validate(value);
  if (result instanceof Promise) return result.then((r) => unwrap(r, where));
  return unwrap(result, where);
}

function unwrap(result: StandardSchemaV1.Result<unknown>, where: Where): unknown {
  if (result.issues) {
    throw new ValidationException(
      result.issues.map((issue) => ({
        in: where,
        path: (issue.path ?? []).map((p) => String(typeof p === 'object' ? p.key : p)).join('.'),
        message: issue.message,
      })),
    );
  }
  return result.value;
}

const then = (value: unknown, fn: (v: unknown) => unknown): unknown =>
  value instanceof Promise ? value.then(fn) : fn(value);

function withValidation(schemas: RouteSchemas, next: Step): Step {
  const { params, query, headers, body } = schemas;
  // Each stage is only included when its schema exists.
  const stages: Array<(ctx: Context) => unknown> = [];
  if (params)
    stages.push((ctx) =>
      then(validate(params, ctx.req.params, 'params'), (v) => (ctx._params = v)),
    );
  if (query)
    stages.push((ctx) => then(validate(query, ctx.query, 'query'), (v) => (ctx._query = v)));
  if (headers)
    stages.push((ctx) =>
      then(validate(headers, Object.fromEntries(ctx.headers), 'headers'), () => undefined),
    );
  if (body) {
    stages.push((ctx) =>
      ctx
        .readBody()
        .catch(() => {
          throw new BadRequestException('Malformed request body');
        })
        .then((raw) => validate(body, raw, 'body'))
        .then((v) => (ctx.body = v)),
    );
  }

  const runFrom = (i: number, ctx: Context): unknown => {
    for (; i < stages.length; i++) {
      const r = stages[i]!(ctx);
      if (r instanceof Promise) {
        const nextIndex = i + 1;
        return r.then(() => runFrom(nextIndex, ctx));
      }
    }
    return next(ctx);
  };
  return (ctx) => runFrom(0, ctx);
}

// ------------------------------------------------------------------ response

export function toResponse(value: unknown, ctx: Context): Response {
  if (value instanceof Response) return value;
  if (value === NO_RESPONSE) return undefined as unknown as Response;

  // Fast path: handler didn't touch status/headers.
  if (ctx._status === 0 && ctx._headers === undefined) {
    if (typeof value === 'string') return new Response(value);
    if (value === undefined || value === null) return new Response(null, { status: 204 });
    if (
      value instanceof Blob ||
      value instanceof ReadableStream ||
      value instanceof ArrayBuffer ||
      value instanceof Uint8Array
    ) {
      return new Response(value);
    }
    return Response.json(value);
  }

  const init: ResponseInit = { status: ctx._status || undefined, headers: ctx._headers };
  if (typeof value === 'string') return new Response(value, init);
  if (value === undefined || value === null)
    return new Response(null, { ...init, status: ctx._status || 204 });
  if (
    value instanceof Blob ||
    value instanceof ReadableStream ||
    value instanceof ArrayBuffer ||
    value instanceof Uint8Array
  ) {
    return new Response(value, init);
  }
  return Response.json(value, init);
}

// -------------------------------------------------------------------- errors

function createErrorHandler(
  filters: ExceptionFilter[],
  onUnhandled: (error: unknown, ctx: Context) => void,
): (error: unknown, ctx: Context) => Response | Promise<Response> {
  const entries = filters.map((f) => ({ filter: f, types: getCatchTypes(f.constructor) }));
  // Filter selection is cached per error constructor (Nest scans with instanceof every time).
  const cache = new Map<Function, ExceptionFilter | null>();

  const select = (error: unknown): ExceptionFilter | null => {
    const ctor = typeof error === 'object' && error !== null ? error.constructor : Object;
    let hit = cache.get(ctor);
    if (hit === undefined) {
      hit =
        entries.find((e) => e.types.length === 0 || e.types.some((t) => error instanceof t))
          ?.filter ?? null;
      cache.set(ctor, hit);
    }
    return hit;
  };

  const fallback = (error: unknown, ctx: Context): Response => {
    if (error instanceof HttpException) return error.toResponse();
    onUnhandled(error, ctx);
    return Response.json({ statusCode: 500, message: 'Internal Server Error' }, { status: 500 });
  };

  return (error, ctx) => {
    const filter = entries.length ? select(error) : null;
    if (!filter) return fallback(error, ctx);
    try {
      const out = filter.catch(error, ctx);
      if (out instanceof Promise)
        return out.then((v) => toResponse(v, ctx)).catch((e: unknown) => fallback(e, ctx));
      return toResponse(out, ctx);
    } catch (e) {
      return fallback(e, ctx);
    }
  };
}
