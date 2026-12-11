import type { Attributes } from '@bunavel/core/internal';
import { trace } from '../trace/trace-api';

/**
 * Runs the method in a span of its own (default name: `Class.method`), child of the active
 * one: errors it throws or rejects with mark the span failed. Without TelemetryModule the
 * method runs as is, after one check.
 *
 *   @Span() async charge(order: Order) { ... }
 *   @Span('billing.charge', { attributes: { 'billing.provider': 'stripe' } })
 */
export function Span(name?: string, options: { attributes?: Attributes } = {}) {
  return function <This, Args extends unknown[], R>(
    method: (this: This, ...args: Args) => R,
    ctx: ClassMethodDecoratorContext<This, (this: This, ...args: Args) => R>,
  ) {
    if (ctx.kind !== 'method') throw new TypeError('@Span() goes on methods');

    // Named after the instance's class, cached per class: a subclass calling the inherited
    // method gets its own name.
    const names = name === undefined ? new WeakMap<object, string>() : undefined;

    const nameFor = (self: This): string => {
      const ctor = (self as { constructor?: { name?: string } } | null)?.constructor;

      if (!names || !ctor) return name ?? `Object.${String(ctx.name)}`;

      let found = names.get(ctor);

      if (found === undefined)
        names.set(ctor, (found = `${ctor.name || 'Object'}.${String(ctx.name)}`));

      return found;
    };

    return function (this: This, ...args: Args): R {
      return trace.startActiveSpan(nameFor(this), () => method.apply(this, args), options);
    };
  };
}
