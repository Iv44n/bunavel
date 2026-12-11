import type { RouteDefinition } from '../../interfaces/route-definition.interface';
import type { Context } from '../context';
import type { HeaderPass } from './middleware-hooks';
import type { MiddlewareFunction, MiddlewareGroup } from './middleware.interface';
import { markNativeStatic } from './native-static';
import { decide, type RouteShape } from './route-matching';

/**
 * The first app.use() middleware when a header-adding one comes later: after the rest of the
 * chain answers, it applies the header passes of those that didn't run for this request
 * (an earlier middleware answered or threw first), in their registration order. The ones that
 * did run already added their headers at their own position.
 * @internal
 */
export function headerPassGuard(passes: HeaderPass[]): MiddlewareFunction {
  const logged = new Set<HeaderPass>();

  /** A pass that throws leaves the response as it was (the early 429 stays a 429), logged once. */
  const failed = (pass: HeaderPass, error: unknown) => {
    if (logged.has(pass)) return;

    logged.add(pass);
    console.error(
      '[bunavel] A header middleware failed to add its headers to an early response ' +
        '(sent without them):',
      error,
    );
  };

  const finish = (ctx: Context, res: Response, i = 0): Response | Promise<Response> => {
    for (; i < passes.length; i++) {
      const pass = passes[i]!;

      if (pass.ran(ctx) || !(res instanceof Response)) continue;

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
          (r) => finish(ctx, r, next),
          (error: unknown) => {
            failed(pass, error);

            return finish(ctx, kept, next);
          },
        );
      }

      res = out;
    }

    return res;
  };

  const guard: MiddlewareFunction = (ctx, next) => {
    const res = next();

    return res instanceof Promise ? res.then((r) => finish(ctx, r)) : finish(ctx, res);
  };

  Object.defineProperty(guard, 'name', { value: 'headerPasses' });

  // It adds nothing to static files of its own.
  return markNativeStatic(guard, { headers: {} });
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
