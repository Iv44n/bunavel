import type { Attributes } from '@bunavel/core/internal';
import { trace } from '../trace/trace-api';

/**
 * Runs the method in a span of its own (default name: `Class.method`), child of the active
 * one: errors it throws or rejects with mark the span failed. Without TelemetryModule the
 * method runs as is, after one check. The span carries `code.function.name` (`Class.method`).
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

    // Named after the class: the instance's (a subclass calling the inherited method gets its
    // own name), or the class itself for a static method. Cached per class.
    const byClass = new WeakMap<object, { name: string; attributes: Attributes }>();
    const member = String(ctx.name);
    /** The decorated class of a static method (from its initializer): the name of last resort. */
    let declaring: string | undefined;

    // Static methods only: the initializer runs once, with the class itself. (An instance
    // method's initializer would run per construction, and a subclass built first would name
    // the base's methods.)
    if (ctx.static)
      ctx.addInitializer(function (this: This) {
        declaring ??= ownerOf(this)?.name || undefined;
      });

    const specFor = (self: This): { name: string; attributes: Attributes } => {
      const owner = ownerOf(self);
      const cached = owner && byClass.get(owner);

      if (cached) return cached;

      const qualified = `${owner?.name || declaring || 'anonymous'}.${member}`;
      const spec = {
        name: name ?? qualified,
        attributes: { 'code.function.name': qualified, ...options.attributes },
      };

      if (owner) byClass.set(owner, spec);

      return spec;
    };

    return function (this: This, ...args: Args): R {
      const spec = specFor(this);

      return trace.startActiveSpan(spec.name, () => method.apply(this, args), {
        attributes: spec.attributes,
      });
    };
  };
}

/** The class a method runs for: `this` itself in a static method, else its constructor. */
function ownerOf(self: unknown): { name?: string } | undefined {
  if (typeof self === 'function') return self as { name?: string };

  const ctor = (self as { constructor?: unknown } | null | undefined)?.constructor;

  return typeof ctor === 'function' ? (ctor as { name?: string }) : undefined;
}
