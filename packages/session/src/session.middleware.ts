import { inject, Injectable } from '@bunavel/core';
import type { Context, Middleware, Next } from '@bunavel/http';
import { handles, managers, SessionHandle } from './session';
import { SessionManager } from './session-manager';

/**
 * Gives every route its session (SessionModule applies it to all of them) and writes what
 * changed when the response goes out. A request that never calls `session(ctx)` costs a
 * WeakMap entry: no cookie parsing, no store hit, nothing written (unless `rolling`, or
 * `saveUninitialized` for a visitor without a session).
 * Runs before guards, so an auth guard can read the session.
 */
@Injectable()
export class SessionMiddleware implements Middleware {
  private readonly manager = inject(SessionManager);
  private readonly rolling = this.manager.options.rolling;
  private readonly saveUninitialized = this.manager.options.saveUninitialized;
  private readonly cookie = this.manager.options.cookie.name;

  use(ctx: Context, next: Next): Response | Promise<Response> {
    managers.set(ctx, this.manager);
    const res = next();

    return res instanceof Promise ? res.then((r) => this.after(ctx, r)) : this.after(ctx, res);
  }

  private after(ctx: Context, res: Response): Response | Promise<Response> {
    let handle = handles.get(ctx);

    if (handle === undefined) {
      // Rolling sessions are extended on every response that carries one, read or not, and
      // saveUninitialized gives every visitor without a session cookie a new one.
      const has = ctx.cookies.has(this.cookie);

      if (has ? !this.rolling : !this.saveUninitialized) return res;

      handle = new SessionHandle(this.manager, ctx);
      handles.set(ctx, handle);
    }

    return handle.commit().then(() => res);
  }
}
