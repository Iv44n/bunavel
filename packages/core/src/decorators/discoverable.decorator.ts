import '../polyfills/symbol-metadata';
import { DECORATED_METHODS } from '../discovery/discovery.constants';
import type {
  DiscoverableDecorator,
  DiscoverableDecoratorFn,
} from '../interfaces/discovery.interface';

/**
 * The method values a decorator stored on this class, as a Map owned by its metadata: a
 * subclass gets a copy of its parent's on first write (as ownList does for lists).
 */
function ownMethods(meta: DecoratorMetadataObject, key: symbol): Map<string | symbol, unknown> {
  const all = (Object.hasOwn(meta, DECORATED_METHODS) ? meta[DECORATED_METHODS] : undefined) as
    Map<symbol, Map<string | symbol, unknown>> | undefined;
  const own = all ?? new Map<symbol, Map<string | symbol, unknown>>();

  if (!all) {
    const inherited = meta[DECORATED_METHODS] as
      Map<symbol, Map<string | symbol, unknown>> | undefined;

    if (inherited) for (const [k, v] of inherited) own.set(k, new Map(v));

    meta[DECORATED_METHODS] = own;
  }

  let methods = own.get(key);

  if (!methods) own.set(key, (methods = new Map()));

  return methods;
}

/** The methods `key`'s decorator is on in `target` (inherited ones too), with their values. */
export function decoratedMethods(
  target: Function | undefined,
  key: symbol | string,
): ReadonlyMap<string | symbol, unknown> | undefined {
  if (typeof key !== 'symbol') return undefined;

  const meta = target?.[Symbol.metadata];
  const all = meta?.[DECORATED_METHODS] as Map<symbol, Map<string | symbol, unknown>> | undefined;

  return all?.get(key);
}

/**
 * A decorator whose metadata discovery can query: `@Dec(value)` on a class stores `value` under
 * `Dec.KEY`; on a public method, under that method's name.
 *
 * `description` names the key (shown when it is logged).
 */
export function createDiscoverableDecorator<T>(
  description = 'discoverable',
): DiscoverableDecorator<T> {
  const key = Symbol(description);

  const decorator = (...args: [value?: T]): DiscoverableDecoratorFn => {
    const value = args[0];

    return (_target, ctx) => {
      if (ctx.kind === 'class') {
        ctx.metadata[key] = value;

        return;
      }

      // Discovery calls methods by name on an instance, so these would never be found.
      if (ctx.static || ctx.private)
        throw new TypeError(
          `${description} can't be used on ${ctx.static ? 'static' : 'private'} method ${String(ctx.name)}: ` +
            'discovery finds public instance methods',
        );

      ownMethods(ctx.metadata, key).set(ctx.name, value);
    };
  };

  return Object.assign(decorator, { KEY: key }) as DiscoverableDecorator<T>;
}
