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
