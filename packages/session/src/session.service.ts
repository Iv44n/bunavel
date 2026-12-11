import { currentCall, inject, Injectable } from '@bunavel/core';
import { Context } from '@bunavel/http';
import type { SessionData } from './interfaces/module-options.interface';
import { session, type SessionHandle } from './session';
import { SessionManager } from './session-manager';

/**
 * Sessions for services: the current request's without passing `ctx` along, or a raw
 * request's (a WebSocket upgrade).
 *
 *   class Cart {
 *     private readonly sessions = inject(SessionService);
 *     async items() { return (await this.sessions.current().get('cart')) ?? []; }
 *   }
 */
@Injectable()
export class SessionService {
  private readonly manager = inject(SessionManager);

  /** The session of `ctx`: the same as `session(ctx)`. */
  of<T extends object = SessionData>(ctx: Context): SessionHandle<T> {
    return session<T>(ctx);
  }

  /** The session of the HTTP request this code runs in; throws outside one. */
  current<T extends object = SessionData>(): SessionHandle<T> {
    return currentSession<T>();
  }

  /** The session data of a raw request, read-only (see SessionManager.read()). */
  read<T extends object = SessionData>(req: Request): Promise<Readonly<Partial<T>> | undefined> {
    return this.manager.read<Partial<T>>(req);
  }
}

/** The session of the HTTP request this code runs in; throws outside one. */
export function currentSession<T extends object = SessionData>(): SessionHandle<T> {
  const call = currentCall();

  if (!(call instanceof Context))
    throw new Error('currentSession(): not inside an HTTP request; pass the request context');

  return session<T>(call);
}
