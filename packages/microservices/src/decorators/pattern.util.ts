import { ownList, readMeta } from '@bunavel/core/internal';
import type { Pattern } from '../interfaces/packet.interface';
import type { PatternHandlerDef, PatternOptions } from '../interfaces/pattern-handler.interface';
import { PATTERNS } from '../microservices.constants';
import { exceedsPatternLimits, patternToRoute } from '../utils/transform-pattern';

/** The decorator behind @MessagePattern and @EventPattern. */
export function patternDecorator(
  name: string,
  kind: PatternHandlerDef['kind'],
  pattern: Pattern | readonly Pattern[],
  options: PatternOptions = {},
  routeFor?: (cls: Function) => string,
) {
  const list = Array.isArray(pattern) ? [...(pattern as Pattern[])] : [pattern as Pattern];

  if (list.length === 0) throw new TypeError(`@${name}: at least one pattern is required`);

  const routes = list.map((p) => {
    const ok =
      (typeof p === 'string' && p !== '') ||
      (typeof p === 'number' && Number.isFinite(p)) ||
      (typeof p === 'object' && p !== null && !Array.isArray(p));

    if (!ok) throw new TypeError(`@${name}: invalid pattern ${String(p)}`);

    // Past a limit, part of the route is a marker: no client could reach the handler.
    if (exceedsPatternLimits(p))
      throw new TypeError(`@${name}: pattern exceeds the limits of a route: ${patternToRoute(p)}`);

    return patternToRoute(p);
  });

  return (_value: unknown, ctx: ClassMethodDecoratorContext): void => {
    // Discovery calls instance methods by name, so these would never be called.
    if (ctx.static || ctx.private)
      throw new TypeError(
        `@${name} can't be used on ${ctx.static ? 'static' : 'private'} method ${String(ctx.name)}`,
      );

    const defs = ownList<PatternHandlerDef>(ctx.metadata, PATTERNS);

    // An override decorated again replaces the parent's patterns for that method.
    for (let i = defs.length - 1; i >= 0; i--) {
      const d = defs[i]!;

      if (d.key === ctx.name && d.owner !== ctx.metadata) defs.splice(i, 1);
    }

    for (const route of routes) {
      defs.push({
        key: ctx.name,
        route,
        kind,
        schema: options.schema,
        ...(options.extras ? { extras: { ...options.extras } } : {}),
        transport: options.transport,
        owner: ctx.metadata,
        ...(routeFor ? { routeFor } : {}),
      });
    }
  };
}

export function getPatternHandlers(target: Function): PatternHandlerDef[] {
  return readMeta<PatternHandlerDef[]>(target, PATTERNS) ?? [];
}
