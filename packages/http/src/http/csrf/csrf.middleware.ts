import { pathnameOf } from '../../utils/pathname-of';
import type { MiddlewareFunction } from '../middleware/middleware.interface';
import { markNativeStatic } from '../middleware/native-static';
import { SAFE_METHODS, SKIP_CSRF } from './csrf.constants';
import { CsrfException } from './csrf.exception';
import { attachToken, checkToken, type TokenConfig, tokenConfig } from './csrf-token';
import type { CsrfOptions } from './interfaces/csrf-options.interface';
import { originFailure, trustedOrigins } from './origin-check';

/**
 * Middleware against cross-site request forgery. Unsafe requests (anything but GET, HEAD and
 * OPTIONS) must come from the app's own origin, judged from `Sec-Fetch-Site` and `Origin`;
 * with `token`, they must also carry a signed token (Bun.CSRF) matching the CSRF cookie.
 * Failures answer 403 with a CsrfException saying why.
 *
 *   app.useCsrf(); // origin check
 *   app.useCsrf({ token: true, secret: config.get('CSRF_SECRET') });
 *
 * `@SkipCsrf()` and `exclude` leave routes out.
 */
export function csrf(options: CsrfOptions = {}): MiddlewareFunction {
  const trusted = trustedOrigins(options.trustedOrigins);
  const allowSameSite = options.allowSameSite === true;
  const exclude = (options.exclude ?? []).map(excluder);
  const secret = options.secret ?? process.env.CSRF_SECRET;
  let token: TokenConfig | undefined;

  if (options.token) {
    if (secret === undefined && process.env.NODE_ENV === 'production') {
      throw new Error(
        'csrf(): tokens need a secret in production (the `secret` option or CSRF_SECRET), ' +
          'shared by every instance; Bun’s default secret is random per process',
      );
    }

    if (secret !== undefined && secret.length < 16)
      throw new Error('csrf(): the secret should be at least 16 characters');

    token = tokenConfig(options.token === true ? {} : options.token, secret);
  }

  const middleware: MiddlewareFunction = (ctx, next) => {
    if (token) attachToken(ctx, token);

    if (SAFE_METHODS.has(ctx.req.method)) return next();

    const skip = ctx.route.metadata.get(SKIP_CSRF);

    if (skip === true) return next();

    if (exclude.length > 0) {
      const path = pathnameOf(ctx.req.url);

      if (exclude.some((x) => x(path))) return next();
    }

    const failure = originFailure(ctx.req, trusted, allowSameSite);

    if (failure !== undefined) throw new CsrfException(failure);

    if (!token) return next();

    return checkToken(token, ctx).then(next);
  };

  Object.defineProperty(middleware, 'name', { value: 'csrf' });

  // It never touches a GET for a static file.
  return markNativeStatic(middleware, { headers: {} });
}

function excluder(x: string | RegExp): (path: string) => boolean {
  if (x instanceof RegExp) {
    return (path) => {
      x.lastIndex = 0;

      return x.test(path);
    };
  }

  if (!x.startsWith('/')) throw new Error(`csrf(): exclude '${x}' must start with '/'`);

  if (x.endsWith('/*')) {
    const base = x.slice(0, -2);

    return (path) => path === base || path.startsWith(`${base}/`);
  }

  return (path) => path === x;
}
