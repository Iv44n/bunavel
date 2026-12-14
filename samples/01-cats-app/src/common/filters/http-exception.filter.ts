import { Catch, HttpException, type Context, type ExceptionFilter } from 'bunavel';

/** Answers every HTTP error with its usual body plus the request path and a timestamp. */
@Catch(HttpException)
export class HttpExceptionFilter implements ExceptionFilter<HttpException> {
  catch(error: HttpException, ctx: Context) {
    const body = typeof error.body === 'string' ? { message: error.body } : error.body;

    ctx.status(error.status);
    // Keep headers the exception carries (WWW-Authenticate, Retry-After...). Response normalizes
    // whichever form they were given in (object, array or Headers).
    new Response(null, { headers: error.headers }).headers.forEach((value, name) => {
      ctx.header(name, value);
    });

    return {
      statusCode: error.status,
      ...body,
      path: new URL(ctx.req.url).pathname,
      timestamp: new Date().toISOString(),
    };
  }
}
