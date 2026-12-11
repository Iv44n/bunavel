import type { CsrfFailure } from './csrf.exception';

/**
 * Whether an unsafe request comes from the app's own pages, from what the browser says about
 * it, the way Go's CrossOriginProtection decides:
 * - `Sec-Fetch-Site` (every current browser): `same-origin` and `none` (typed in, a bookmark)
 *   pass; `same-site` passes only with `allowSameSite`; `cross-site` only from a trusted origin.
 * - Otherwise `Origin` (older browsers): its host must be the request's Host, or the origin
 *   trusted. `Origin: null` (sandboxed frames, some redirects) is refused.
 * - Neither header: not a browser (curl, another server), which can't be made to send a
 *   cookie on a user's behalf, so it passes.
 * The host is compared without the scheme, so the check holds behind a proxy that ends TLS.
 * @internal
 */
export function originFailure(
  req: Request,
  trusted: ReadonlySet<string>,
  allowSameSite: boolean,
): CsrfFailure | undefined {
  const origin = req.headers.get('origin');
  const site = req.headers.get('sec-fetch-site');

  if (origin !== null && trusted.has(origin)) return undefined;

  if (site !== null) {
    if (site === 'same-origin' || site === 'none') return undefined;

    if (site === 'same-site') return allowSameSite ? undefined : 'same-site';

    return 'cross-origin';
  }

  if (origin === null) return undefined;

  if (origin === 'null') return 'null-origin';

  let host: string;

  try {
    host = new URL(origin).host;
  } catch {
    return 'cross-origin';
  }

  return host === (req.headers.get('host') ?? new URL(req.url).host) ? undefined : 'cross-origin';
}

/** Trusted origins in the form browsers send (`https://a.example.com`, no path or slash). @internal */
export function trustedOrigins(list: string[] | undefined): Set<string> {
  const out = new Set<string>();

  for (const raw of list ?? []) {
    let origin: string;

    try {
      origin = new URL(raw).origin;
    } catch {
      throw new Error(
        `csrf(): trustedOrigins: '${raw}' isn't an origin like 'https://example.com'`,
      );
    }

    if (origin === 'null') throw new Error(`csrf(): trustedOrigins: '${raw}' has no origin`);

    out.add(origin);
  }

  return out;
}
