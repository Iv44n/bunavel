import {
  Catch,
  HttpException,
  MethodNotAllowedException,
  type Context,
  type ExceptionFilter,
} from 'bunavel';
import { errorResponse } from './error-page';

/** Routes under this prefix always answer errors with JSON. */
export const API_PREFIX = '/api/';

export function isApiRoute(ctx: Context): boolean {
  return ctx.route.handler !== 'notFound' && ctx.route.path.startsWith(API_PREFIX);
}

/**
 * An `Allow` value as the production app sends it: `GET, HEAD, OPTIONS` becomes `GET,HEAD`.
 * bunavel lists OPTIONS because it answers a plain OPTIONS itself; the production app doesn't
 * list it, and joins the methods without spaces.
 */
export function productionAllow(allow: string): string {
  return allow
    .split(',')
    .map((m) => m.trim())
    .filter((m) => m !== '' && m !== 'OPTIONS')
    .join(',');
}

/**
 * Errors as the production app answers them: `{"message":"..."}` on API routes and for clients
 * that want JSON, the HTML error page otherwise. Requests no route matches arrive here too, as
 * a 404 or a 405. Unexpected errors are logged and become a generic 500, with no details.
 */
@Catch()
export class ErrorFilter implements ExceptionFilter {
  catch(error: unknown, ctx: Context): Response {
    if (error instanceof HttpException) {
      const res = errorResponse(
        ctx.req,
        isApiRoute(ctx),
        error.status,
        error.message,
        error.headers,
      );
      const allow = error instanceof MethodNotAllowedException && res.headers.get('allow');

      if (allow) res.headers.set('allow', productionAllow(allow));

      return res;
    }

    console.error(error);

    return errorResponse(ctx.req, isApiRoute(ctx), 500, 'Server Error');
  }
}
