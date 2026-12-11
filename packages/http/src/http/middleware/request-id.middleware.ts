import { currentObservedCall } from '@bunavel/core/internal';
import type { Context } from '../context';
import type { MiddlewareFunction } from './middleware.interface';

export interface RequestIdOptions {
  /** Header read from the request and set on the response. Default 'x-request-id'. */
  header?: string;
  /**
   * Reuse a valid incoming id (from a load balancer, an upstream service or the client), so
   * one id follows the request across services. Default true. Set false at an edge where
   * clients shouldn't choose the id that appears in your logs.
   */
  trustIncoming?: boolean;
  /**
   * Whether an incoming id is acceptable. Default: 1 to 128 characters from
   * `A-Z a-z 0-9 - _ . : / + = @ ~`, which covers UUIDs, ULIDs, base64 and the ids that
   * AWS, Heroku and nginx send, and keeps spaces, quotes and control characters out of logs.
   */
  validate?: (id: string) => boolean;
  /** New ids. Default `Bun.randomUUIDv7()`: time-ordered, so ids sort by arrival in logs. */
  generate?: () => string;
}

const SAFE_ID = /^[\w.:/+=@~-]{1,128}$/;

/**
 * Middleware that gives every request an id: the incoming `X-Request-Id` when it is valid,
 * else a new UUIDv7. The id is on `ctx.requestId`, echoed in the response (error responses
 * included), and in the app's default unhandled-error log line.
 *
 *   app.use(requestId());
 */
export function requestId(options: RequestIdOptions = {}): MiddlewareFunction {
  const header = (options.header ?? 'x-request-id').toLowerCase();
  const trust = options.trustIncoming ?? true;
  const validate = options.validate ?? ((id: string) => SAFE_ID.test(id));
  const generate = options.generate ?? (() => Bun.randomUUIDv7());

  const echo = (res: Response, id: string): Response => {
    try {
      res.headers.set(header, id);

      return res;
    } catch {
      // Immutable headers (a mounted handler returning fetch()'s Response): copy.
      const headers = new Headers(res.headers);

      headers.set(header, id);

      return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
    }
  };

  const middleware: MiddlewareFunction = (ctx: Context, next) => {
    // This middleware's options decide the id, LoggerModule's or not: it replaces one the
    // logger gave the request, on the Context and on the observed call alike, so the logs,
    // the access line and the response agree.
    const incoming = trust ? ctx.req.headers.get(header) : null;
    const id = incoming !== null && validate(incoming) ? incoming : generate();

    ctx.requestId = id;
    const call = currentObservedCall();

    if (call) {
      const before = call.requestId;

      call.requestId = id;

      // The logger's echoed header, if it asked for one, carries the same id.
      if (call.responseHeaders && before !== undefined)
        for (const pair of call.responseHeaders) if (pair[1] === before) pair[1] = id;
    }

    const res = next();

    // Synchronous routes stay promise-free.
    return res instanceof Promise ? res.then((r) => echo(r, id)) : echo(res, id);
  };

  Object.defineProperty(middleware, 'name', { value: 'requestId' });

  return middleware;
}
