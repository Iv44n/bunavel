import { toResponse } from '../http/compiler/response';
import type { Context } from '../http/context';
import { MethodNotAllowedException, NotFoundException } from '../http/exceptions/http-exceptions';
import type { AllowLookup } from '../http/router/allowed-methods';
import { notFound } from '../utils/not-found';
import { pathnameOf } from '../utils/pathname-of';

/**
 * Why no route answered a request: undefined for a 404, else the `Allow` header of its path,
 * which routes answer with other methods (a 405, or a 204 for a plain OPTIONS).
 * @internal
 */
export function missAllow(req: Request, allowed: AllowLookup | undefined): string | undefined {
  if (allowed === undefined) return undefined;

  const methods = allowed(pathnameOf(req.url));

  // No route on the path, or one for this method that didn't answer (a version it lacks).
  if (methods === undefined || methods.routed.has(req.method)) return undefined;

  return methods.allow;
}

const optionsAnswer = (allow: string) => new Response(null, { status: 204, headers: { allow } });

/**
 * The miss with nothing around it (no middleware, filters or Context): the default 404, 405 or
 * OPTIONS answer, built without an exception.
 * @internal
 */
export function plainMiss(req: Request, allowed: AllowLookup | undefined): Response {
  const allow = missAllow(req, allowed);

  if (allow === undefined) return notFound();

  if (req.method === 'OPTIONS') return optionsAnswer(allow);

  return Response.json(
    { statusCode: 405, message: 'Method Not Allowed' },
    { status: 405, headers: { allow } },
  );
}

/**
 * The miss inside middleware or with global filters: the 404 and 405 are exceptions the filters
 * answer, as a route's error would be; the OPTIONS answer gets ctx.header() headers, as any
 * handler's response does.
 * @internal
 */
export function contextMiss(
  ctx: Context,
  allowed: AllowLookup | undefined,
  handleError: (error: unknown, ctx: Context) => Response | Promise<Response>,
): Response | Promise<Response> {
  const allow = missAllow(ctx.req, allowed);

  if (allow === undefined) return handleError(new NotFoundException(), ctx);

  if (ctx.req.method === 'OPTIONS') return toResponse(optionsAnswer(allow), ctx);

  return handleError(new MethodNotAllowedException(undefined, { headers: { allow } }), ctx);
}
