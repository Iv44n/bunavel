import { addVary, withHeaders } from '../compression/vary';
import type { Context } from '../context';
import type { MiddlewareFunction, Next } from '../middleware/middleware.interface';
import { markHeaderPass, onRoutesCompiled, routeApp } from '../middleware/middleware-hooks';
import { markNativeStatic } from '../middleware/native-static';
import { pathnameOf } from '../../utils/pathname-of';
import { CORS_OPTIONS } from './cors.constants';
import { type CorsPolicy, corsPolicy } from './cors-policy';
import { type CorsRouteLookup, corsRouteLookup } from './cors-routes';
import type { CorsOptions } from './interfaces/cors-options.interface';

/**
 * Middleware that answers CORS preflights and adds the CORS headers to responses, errors and
 * 404s included. With a fixed origin (`'*'` or one string) every response carries the same
 * headers; otherwise every response gets `Vary: Origin`, and requests with an allowed Origin
 * get the headers. Routes may override the options with `@Cors()`; the merged settings of the
 * routes it always applies to are checked when the routes compile, so a conflict fails the
 * boot (others are checked on first use).
 *
 *   app.enableCors({ origin: ['https://app.example.com', /\.example\.com$/], credentials: true });
 *   consumer.apply(cors({ origin: true })).forRoutes('/public/*');
 *
 * It runs where it's registered, so an `origin` function sees what earlier middleware set on
 * `ctx`. As app.use() middleware, responses that earlier middleware answer or fail with still
 * get its headers (see HeaderPass); the `origin` function then runs after that middleware,
 * without the state of the middleware between it and cors() that never ran.
 *
 * Middleware registered before it also sees preflights: an auth check there answers them 401,
 * which fails every non-simple cross-origin request. Register cors() before auth, or let
 * `OPTIONS` requests with `Access-Control-Request-Method` through.
 */
export function cors(options: CorsOptions = {}): MiddlewareFunction {
  const base = corsPolicy(options, 'cors()');
  /** Each route's merged @Cors() policy, by its metadata (one Map per route of each app). */
  const merged = new WeakMap<ReadonlyMap<unknown, unknown>, CorsPolicy>();

  const policyFor = (route: ReadonlyMap<unknown, unknown> | undefined): CorsPolicy => {
    const own = route?.get(CORS_OPTIONS) as CorsOptions | undefined;

    if (route === undefined || own === undefined) return base;

    let p = merged.get(route);

    // Not checked at compile (a route it covers only on some paths): checked now.
    if (!p) merged.set(route, (p = corsPolicy({ ...options, ...own }, '@Cors()')));

    return p;
  };

  /** Per app: the route a preflight is for, from the routes it covers (rebuilt per compile). */
  const lookups = new WeakMap<object, CorsRouteLookup>();
  /** The app of each controller route it covers (404, mount and static routes name theirs). */
  const appOf = new WeakMap<ReadonlyMap<unknown, unknown>, object>();

  const headersFor =
    (ctx: Context, p: CorsPolicy, preflight: boolean, allowed: string | undefined) =>
    (h: Headers) => {
      if (p.fixed === undefined) addVary(h, 'Origin');

      for (const field of p.vary) addVary(h, field);

      if (allowed === undefined) return;

      h.set('access-control-allow-origin', allowed);

      for (const k in p.common) h.set(k, p.common[k]!);

      if (!preflight) return;

      for (const k in p.preflight) h.set(k, p.preflight[k]!);

      if (p.reflectHeaders) {
        const asked = ctx.req.headers.get('access-control-request-headers');

        if (asked) h.set('access-control-allow-headers', asked);

        addVary(h, 'Access-Control-Request-Headers');
      }
    };

  /** The policy and allowed origin for a request (a promise with an async origin function). */
  const decide = (
    ctx: Context,
    preflight: boolean,
  ): { p: CorsPolicy; allowed: string | undefined | Promise<string | undefined> } => {
    const req = ctx.req;
    let route: ReadonlyMap<unknown, unknown> | undefined = ctx.route.metadata;

    if (preflight && !route.has(CORS_OPTIONS)) {
      // A preflight reaches the route only if it has an OPTIONS handler: find the route it's for.
      // A preflight reaches a route only through an OPTIONS handler (an @Options() route, a
      // mount) or the 404: unless that route has its own @Cors(), the route the browser asks
      // about decides, so an OPTIONS handler can't lift a @Cors(false) on DELETE.
      const app = routeApp(route) ?? appOf.get(route);

      route =
        app &&
        lookups.get(app)?.(req.headers.get('access-control-request-method')!, pathnameOf(req.url));
    }

    const p = policyFor(route);
    const origin = req.headers.get('origin');

    // No Origin: not a CORS request, but a cache may hand this response to one. A fixed policy
    // sends its usual headers (as natively served files do); any other varies by Origin.
    return { p, allowed: origin === null ? p.fixed : p.allow(origin, ctx) };
  };

  const respond = (
    ctx: Context,
    next: Next,
    p: CorsPolicy,
    preflight: boolean,
    allowed: string | undefined,
  ): Response | Promise<Response> => {
    const headers = headersFor(ctx, p, preflight, allowed);

    if (preflight && !p.preflightContinue) {
      const h = new Headers({ 'content-length': '0' });

      headers(h);

      return new Response(null, { status: p.optionsSuccessStatus, headers: h });
    }

    const res = next();

    return res instanceof Promise
      ? res.then((r) => withHeaders(r, undefined, headers))
      : withHeaders(res, undefined, headers);
  };

  const middleware: MiddlewareFunction = (ctx, next) => {
    const req = ctx.req;
    const preflight = isPreflight(req);
    const { p, allowed } = decide(ctx, preflight);

    if (p.off) return next();

    return allowed instanceof Promise
      ? allowed.then((a) => respond(ctx, next, p, preflight, a))
      : respond(ctx, next, p, preflight, allowed);
  };

  Object.defineProperty(middleware, 'name', { value: 'cors' });
  markHeaderPass(middleware, {
    // An earlier middleware answered (a 403, a 429): the plain response headers, no preflight.
    apply: (ctx, res) => {
      // A preflight still takes its target route's @Cors() (an @Cors(false) sends nothing),
      // though only the plain response headers go on the early answer.
      const { p, allowed } = decide(ctx, isPreflight(ctx.req));

      if (p.off) return res;

      const set = (a: string | undefined) =>
        withHeaders(res, undefined, headersFor(ctx, p, false, a));

      return allowed instanceof Promise ? allowed.then(set) : set(allowed);
    },
  });
  onRoutesCompiled(middleware, (covered, app) => {
    // Each @Cors() it always applies to, merged now: a conflict (credentials with '*') fails
    // the boot, naming the route. Routes it covers only on some paths are checked on first use.
    for (const { def, coverage } of covered) {
      const own = def.metadata.get(CORS_OPTIONS) as CorsOptions | undefined;

      if (own === undefined || coverage !== 'always' || merged.has(def.metadata)) continue;

      const where = `@Cors() on ${def.method} ${def.path}`;

      merged.set(def.metadata, corsPolicy({ ...options, ...own }, where));
    }

    lookups.set(app, corsRouteLookup(covered.map((c) => c.def)));

    for (const { def } of covered) if (def.kind === 'controller') appOf.set(def.metadata, app);
  });

  // A fixed origin: natively served files can carry the same headers instead.
  if (base.off) return markNativeStatic(middleware, { headers: {} });

  if (base.fixed === undefined) return middleware;

  return markNativeStatic(middleware, {
    headers: {
      'access-control-allow-origin': base.fixed,
      ...base.common,
      ...(base.vary.length > 0 && { vary: base.vary.join(', ') }),
    },
  });
}

const isPreflight = (req: Request): boolean =>
  req.method === 'OPTIONS' && req.headers.has('access-control-request-method');
