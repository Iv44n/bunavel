import type { Context } from '../context';
import type { MiddlewareFunction } from '../middleware/middleware.interface';
import { markHeaderPass } from '../middleware/middleware-hooks';
import { markNativeStatic } from '../middleware/native-static';
import { compileCsp, nonceOf } from './csp';
import type { SecurityHeadersOptions } from './interfaces/security-headers-options.interface';

/**
 * Middleware that sets a secure default set of response headers: Content-Security-Policy,
 * Strict-Transport-Security, X-Content-Type-Options, X-Frame-Options, Referrer-Policy,
 * Cross-Origin-Opener-Policy and -Resource-Policy, Origin-Agent-Cluster and a few legacy ones,
 * and removes X-Powered-By. The values are worked out once; per request it only sets them
 * (a header the response already has is kept, so a route can send its own). Bun's natively
 * served static files carry them too.
 *
 *   app.useSecurityHeaders(); // or app.use(securityHeaders({ xFrameOptions: 'DENY' }))
 */
export function securityHeaders(options: SecurityHeadersOptions = {}): MiddlewareFunction {
  const fixed = fixedHeaders(options);
  const csp =
    options.contentSecurityPolicy === false
      ? undefined
      : compileCsp(
          options.contentSecurityPolicy ?? {},
          options.xFrameOptions === 'DENY'
            ? "'none'"
            : options.xFrameOptions === false
              ? undefined
              : "'self'",
        );

  if (csp) fixed[csp.header] = csp.value;

  const entries = Object.entries(fixed);
  const strip = options.removePoweredBy !== false;

  const apply = (ctx: Context, res: Response): Response => {
    // A taken-over request (a WebSocket upgrade) has no response.
    if (!(res instanceof Response)) return res;

    let h = res.headers;

    const set = (headers: Headers) => {
      for (const [k, v] of entries) if (!headers.has(k)) headers.set(k, v);

      if (csp) {
        const nonce = nonceOf(ctx);

        // The handler asked for a nonce: the policy must allow it (over the fixed value).
        if (nonce !== undefined && headers.get(csp.header) === csp.value)
          headers.set(csp.header, csp.withNonce(nonce));
      }

      if (strip) headers.delete('x-powered-by');
    };

    try {
      set(h);

      return res;
    } catch {
      // Immutable headers (a Response from fetch()): copy.
      h = new Headers(h);
      set(h);

      return new Response(res.body, { status: res.status, statusText: res.statusText, headers: h });
    }
  };

  /** Requests it ran on (for its header pass). */
  const ran = new WeakSet<object>();

  const middleware: MiddlewareFunction = (ctx, next) => {
    ran.add(ctx);
    const res = next();

    return res instanceof Promise ? res.then((r) => apply(ctx, r)) : apply(ctx, res);
  };

  Object.defineProperty(middleware, 'name', { value: 'securityHeaders' });
  // Runs where it's registered; what an earlier app.use() middleware answers or fails with (a
  // CSRF 403) gets the same headers from the app's middleware chain.
  markHeaderPass(middleware, { ran: (ctx) => ran.has(ctx), apply });

  return markNativeStatic(middleware, { headers: fixed });
}

/** Every header but CSP, checked at boot. */
function fixedHeaders(o: SecurityHeadersOptions): Record<string, string> {
  const h: Record<string, string> = {};

  const oneOf = <T extends string>(name: string, value: T, allowed: readonly T[]): T => {
    if (!allowed.includes(value))
      throw new Error(`securityHeaders(): ${name} must be one of ${allowed.join(', ')}`);

    return value;
  };

  if (o.strictTransportSecurity !== false) {
    const s = o.strictTransportSecurity ?? {};
    const maxAge = s.maxAge ?? 31_536_000;

    if (!Number.isInteger(maxAge) || maxAge < 0)
      throw new Error('securityHeaders(): strictTransportSecurity.maxAge must be whole seconds');

    let v = `max-age=${maxAge}`;

    if (s.includeSubDomains !== false) v += '; includeSubDomains';

    if (s.preload === true) v += '; preload';

    h['strict-transport-security'] = v;
  }

  if (o.xContentTypeOptions !== false) h['x-content-type-options'] = 'nosniff';

  if (o.xFrameOptions !== false)
    h['x-frame-options'] = oneOf('xFrameOptions', o.xFrameOptions ?? 'SAMEORIGIN', [
      'DENY',
      'SAMEORIGIN',
    ]);

  if (o.referrerPolicy !== false) {
    const v = o.referrerPolicy ?? 'no-referrer';
    const list = Array.isArray(v) ? v : [v];

    for (const p of list) oneOf('referrerPolicy', p, REFERRER_POLICIES);

    h['referrer-policy'] = list.join(',');
  }

  const policy = <T extends string>(
    key: keyof SecurityHeadersOptions,
    header: string,
    fallback: T | false,
    allowed: readonly T[],
  ) => {
    const v = (o[key] as T | false | undefined) ?? fallback;

    if (v !== false) h[header] = oneOf(key, v, allowed);
  };

  policy('crossOriginOpenerPolicy', 'cross-origin-opener-policy', 'same-origin', [
    'same-origin',
    'same-origin-allow-popups',
    'unsafe-none',
  ]);
  policy('crossOriginResourcePolicy', 'cross-origin-resource-policy', 'same-origin', [
    'same-origin',
    'same-site',
    'cross-origin',
  ]);
  policy('crossOriginEmbedderPolicy', 'cross-origin-embedder-policy', false, [
    'require-corp',
    'credentialless',
    'unsafe-none',
  ]);

  if (o.originAgentCluster !== false) h['origin-agent-cluster'] = '?1';

  policy('xDnsPrefetchControl', 'x-dns-prefetch-control', 'off', ['on', 'off']);

  if (o.xDownloadOptions !== false) h['x-download-options'] = 'noopen';

  policy('xPermittedCrossDomainPolicies', 'x-permitted-cross-domain-policies', 'none', [
    'none',
    'master-only',
    'by-content-type',
    'all',
  ]);

  if (o.xXssProtection !== false) h['x-xss-protection'] = '0';

  return h;
}

const REFERRER_POLICIES = [
  'no-referrer',
  'no-referrer-when-downgrade',
  'origin',
  'origin-when-cross-origin',
  'same-origin',
  'strict-origin',
  'strict-origin-when-cross-origin',
  'unsafe-url',
] as const;
