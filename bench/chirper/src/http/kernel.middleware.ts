import { BadRequestException, type MiddlewareFunction } from 'bunavel';

/** The host of a URL or `Host` header, lowercased, without scheme, port or path. */
export function hostOf(value: string): string {
  const scheme = value.indexOf('://');
  let authority = scheme === -1 ? value : value.slice(scheme + 3);
  const cut = authority.search(/[/?#]/);

  if (cut !== -1) authority = authority.slice(0, cut);

  if (authority.startsWith('[')) {
    const end = authority.indexOf(']');

    return (end === -1 ? authority : authority.slice(0, end + 1)).toLowerCase();
  }

  const colon = authority.indexOf(':');

  return (colon === -1 ? authority : authority.slice(0, colon)).toLowerCase();
}

/**
 * Rejects requests for a host other than APP_URL's (or one of its subdomains) with 400
 * `Bad request.`. Off in the `local` and `testing` environments.
 */
export function trustHosts(appUrl: string, enabled: boolean): MiddlewareFunction {
  const appHost = hostOf(appUrl);
  const suffix = `.${appHost}`;

  const middleware: MiddlewareFunction = (ctx, next) => {
    if (enabled) {
      const host = hostOf(ctx.req.headers.get('host') ?? '');

      if (host !== appHost && !host.endsWith(suffix)) throw new BadRequestException('Bad request.');
    }

    return next();
  };

  Object.defineProperty(middleware, 'name', { value: 'trustHosts' });

  return middleware;
}

const VARY = 'access-control-request-method, access-control-request-headers';

/**
 * CORS for the API paths: any origin. A preflight (`OPTIONS` with
 * `Access-Control-Request-Method`) is answered here with 204; other requests get the headers on
 * their response, errors and 405s included.
 */
export const apiCors: MiddlewareFunction = (ctx, next) => {
  const req = ctx.req;

  if (req.method === 'OPTIONS' && req.headers.has('access-control-request-method')) {
    return new Response(null, {
      status: 204,
      headers: {
        vary: VARY,
        'access-control-allow-origin': '*',
        'access-control-allow-methods': req.headers.get('access-control-request-method')!,
        'access-control-allow-headers': req.headers.get('access-control-request-headers') ?? '',
      },
    });
  }

  const add = (res: Response) => {
    res.headers.set('vary', VARY);
    res.headers.set('access-control-allow-origin', '*');

    return res;
  };

  const res = next();

  return res instanceof Promise ? res.then(add) : add(res);
};
