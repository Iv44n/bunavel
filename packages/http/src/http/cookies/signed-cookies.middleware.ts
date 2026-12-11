import type { RequestContext } from '../interfaces/ctx.interface';
import type { MiddlewareFunction } from '../middleware/middleware.interface';
import { markNativeStatic } from '../middleware/native-static';
import type { SignedCookiesOptions } from './interfaces/signed-cookies-options.interface';
import { SignedCookies } from './signed-cookies';

/** The app's SignedCookies, per request (see app.useSignedCookies()). */
const jars = new WeakMap<object, SignedCookies>();

/** A request's view of its signed cookies, bound to the app's keys. */
export interface RequestSignedCookies {
  get(name: string): string | null;
  has(name: string): boolean;
  set(name: string, value: string, options?: Parameters<SignedCookies['set']>[3]): void;
  delete(name: string, options?: Parameters<SignedCookies['delete']>[2]): void;
}

/**
 * Middleware that gives handlers the app's signed cookies through `signedCookies(ctx)`.
 *
 *   app.useSignedCookies({ keys: [process.env.COOKIE_KEY!] });
 */
export function signedCookiesMiddleware(
  options: SignedCookiesOptions | SignedCookies,
): MiddlewareFunction {
  const jar = options instanceof SignedCookies ? options : new SignedCookies(options);

  const middleware: MiddlewareFunction = (ctx, next) => {
    jars.set(ctx, jar);

    return next();
  };

  Object.defineProperty(middleware, 'name', { value: 'signedCookies' });

  // Nothing to add to a static file's response.
  return markNativeStatic(middleware, { headers: {} });
}

/**
 * The request's signed cookies (needs `app.useSignedCookies()`): get() returns a value only
 * when one of the keys verifies it, set() signs with the current key and the secure defaults.
 *
 *   signedCookies(ctx).set('sid', session.id, { maxAge: 3600 });
 *   const sid = signedCookies(ctx).get('sid');
 */
export function signedCookies(ctx: RequestContext): RequestSignedCookies {
  const jar = jars.get(ctx);

  if (jar === undefined)
    throw new Error(
      'signedCookies(): no keys for this request; call app.useSignedCookies({ keys })',
    );

  return {
    get: (name) => jar.get(ctx, name),
    has: (name) => jar.has(ctx, name),
    set: (name, value, options) => jar.set(ctx, name, value, options),
    delete: (name, options) => jar.delete(ctx, name, options),
  };
}
