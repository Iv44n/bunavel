import { Catch, HttpException, type Context, type ExceptionFilter } from 'bunavel';
import { errorResponse } from './error-page';

/** Routes under this prefix always answer errors with JSON. */
export const API_PREFIX = '/api/';

export function isApiRoute(ctx: Context): boolean {
  return ctx.route.handler !== 'notFound' && ctx.route.path.startsWith(API_PREFIX);
}

/**
 * Errors as the production app answers them: `{"message":"..."}` on API routes and for clients
 * that want JSON, the HTML error page otherwise. Unexpected errors are logged and become a
 * generic 500, with no details.
 */
@Catch()
export class ErrorFilter implements ExceptionFilter {
  catch(error: unknown, ctx: Context): Response {
    if (error instanceof HttpException)
      return errorResponse(ctx.req, isApiRoute(ctx), error.status, error.message, error.headers);

    console.error(error);

    return errorResponse(ctx.req, isApiRoute(ctx), 500, 'Server Error');
  }
}
