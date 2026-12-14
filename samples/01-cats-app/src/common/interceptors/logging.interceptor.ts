import type { Context, Interceptor, InterceptorNext } from 'bunavel';

/** Times the handler, logs it and reports it in an `x-response-time` header. */
export class LoggingInterceptor implements Interceptor {
  async intercept(ctx: Context, next: InterceptorNext) {
    const start = performance.now();
    const result = await next();
    const ms = (performance.now() - start).toFixed(2);

    ctx.header('x-response-time', `${ms}ms`);
    console.log(`[handler] ${ctx.req.method} ${ctx.route.path} ${ms}ms`);

    return result;
  }
}
