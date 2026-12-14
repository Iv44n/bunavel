import { Injectable, type Context, type Middleware, type Next } from 'bunavel';

/** Logs every request on the way in and its status on the way out. */
@Injectable()
export class LoggerMiddleware implements Middleware {
  async use(ctx: Context, next: Next) {
    const path = new URL(ctx.req.url).pathname;

    console.log(`--> ${ctx.req.method} ${path}`);

    const res = await next();

    console.log(`<-- ${ctx.req.method} ${path} ${res.status}`);

    return res;
  }
}
