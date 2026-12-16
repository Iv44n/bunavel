import type { RouteDefinition } from '../../interfaces/route-definition.interface';
import type { Context } from '../context';
import { headerPassOf, type HeaderPass } from './middleware-hooks';
import type { MiddlewareFunction, MiddlewareGroup } from './middleware.interface';
import { decide, type RouteShape } from './route-matching';

/** Passes whose failure was logged: once per middleware instance. */
const logged = new WeakSet<HeaderPass>();

/** A pass that throws leaves the response as it was (the early 429 stays a 429), logged once. */
function failed(pass: HeaderPass, error: unknown): void {
  if (logged.has(pass)) return;

  logged.add(pass);
  console.error(
    '[bunavel] A header middleware failed to add its headers to an early response ' +
      '(sent without them):',
    error,
  );
}

/**
 * For each position in a middleware chain, the header passes of the middleware after it, or
 * undefined when no header-adding middleware (CORS, security headers) follows another one. Worked
 * out when the chain is composed; a chain without any costs nothing per request.
 * @internal
 */
export function laterPasses(
  fns: readonly MiddlewareFunction[],
): (HeaderPass[] | undefined)[] | undefined {
  const passes = fns.map(headerPassOf);

  if (!passes.slice(1).some((p) => p !== undefined)) return undefined;

  return fns.map((_, i) => {
    const after = passes.slice(i + 1).filter((p): p is HeaderPass => p !== undefined);

    return after.length === 0 ? undefined : after;
  });
}

/**
 * Applies the header passes of middleware that never ran (an earlier one answered or threw
 * first, without calling next()) to that early response, in registration order.
 * @internal
 */
export function applyPasses(
  passes: readonly HeaderPass[],
  ctx: Context,
  res: Response | Promise<Response>,
  i = 0,
): Response | Promise<Response> {
  if (res instanceof Promise) return res.then((r) => applyPasses(passes, ctx, r, i));

  for (; i < passes.length; i++) {
    const pass = passes[i]!;

    if (!(res instanceof Response)) return res;

    let out: Response | Promise<Response>;

    try {
      out = pass.apply(ctx, res);
    } catch (error) {
      failed(pass, error);
      continue;
    }

    if (out instanceof Promise) {
      const next = i + 1;
      const kept = res;

      return out.then(
        (r) => applyPasses(passes, ctx, r, next),
        (error: unknown) => {
          failed(pass, error);

          return applyPasses(passes, ctx, kept, next);
        },
      );
    }

    res = out;
  }

  return res;
}

/** The RouteShape of a compiled route definition. @internal */
export const shapeOf = (d: RouteDefinition): RouteShape => ({
  methods:
    d.method === '*' ? ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'] : [d.method],
  template: d.path,
  controller: d.controller,
  version: d.version,
});

/**
 * Whether a module group's middleware applies to a route: on every request to it, on some
 * (path-dependent targets), or never.
 * @internal
 */
export function groupCoverage(
  g: Pick<MiddlewareGroup, 'include' | 'exclude'>,
  shape: RouteShape,
): 'always' | 'maybe' | 'never' {
  const include = g.include.map((t) => decide(t, shape));

  if (include.every((d) => d === 'never')) return 'never';

  const exclude = g.exclude.map((t) => decide(t, shape));

  if (exclude.some((d) => d === 'always')) return 'never';

  return include.includes('always') && !exclude.includes('maybe') ? 'always' : 'maybe';
}
