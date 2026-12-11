import { ownList } from '@bunavel/core/internal';
import { LocksError } from '../errors';
import type { LockContext } from '../interfaces/lock-context.interface';
import type { LockDecoratorOptions } from '../interfaces/lock-decorator-options.interface';
import type { DecoratedRunner, MethodDef, MethodPlan } from '../interfaces/method-plan.interface';
import { LOCKED } from '../locks.constants';
import { toMs } from '../utils/to-ms';

/** @internal Which Locks service runs each provider instance's decorated methods. */
export const bindings = new WeakMap<object, DecoratedRunner>();

const plans = new WeakMap<Function, MethodPlan>();

// ---- typing ----

type LastIndex<A extends unknown[]> =
  Required<A> extends [...infer I, unknown] ? I['length'] : never;

type IsAny<T> = 0 extends 1 & T ? true : false;

/** Whether the tuple's last element is optional (`[a: string, lock?: LockContext]`). */
type LastIsOptional<A extends unknown[]> = A extends [...unknown[], unknown] ? false : true;

/**
 * True when the method's last parameter is exactly `lock?: LockContext`: optional, and
 * typed LockContext (not any, unknown, an unconstrained generic or a wider union).
 */
type IsContextSlot<A extends unknown[]> = number extends A['length']
  ? false
  : A extends []
    ? false
    : LastIsOptional<A> extends false
      ? false
      : IsAny<A[LastIndex<A>]> extends true
        ? false
        : unknown extends A[LastIndex<A>]
          ? false
          : [Exclude<A[LastIndex<A>], undefined>] extends [LockContext]
            ? [LockContext] extends [Exclude<A[LastIndex<A>], undefined>]
              ? true
              : false
            : false;

/**
 * `context: true` needs a `lock?: LockContext` last parameter to fill; without it, such a
 * parameter would silently stay undefined, so it asks for `context: true`.
 */
type ContextCheck<A extends unknown[], C> = C extends true
  ? IsContextSlot<A> extends true
    ? unknown
    : {
        "locks: with context: true, the method's last parameter must be declared `lock?: LockContext` (optional, exactly LockContext)": never;
      }
  : IsContextSlot<A> extends true
    ? {
        'locks: to receive the LockContext in `lock?: LockContext`, pass { context: true } (to each lock decorator of the method)': never;
      }
    : unknown;

/** A skipped call resolves to undefined, so the method's result must allow it. */
type SkipCheck<R> =
  undefined extends Awaited<R>
    ? unknown
    : {
        'locks: a skipped call returns undefined, so the method must return void, Promise<void> or a type that includes undefined': never;
      };

type Method<This, A extends unknown[], R> = (this: This, ...args: A) => R;

export function lockDecorator<O extends LockDecoratorOptions>(
  kind: 'oneInstance' | 'withoutOverlapping',
  options: O,
) {
  const name = kind === 'oneInstance' ? '@OnOneInstance' : '@WithoutOverlapping';

  if (typeof options !== 'object' || options === null)
    throw new TypeError(`${name}: options must be an object`);

  if (options.key !== undefined && (typeof options.key !== 'string' || options.key === ''))
    throw new TypeError(`${name}: key must be a non-empty string, got ${String(options.key)}`);

  const ttl = options.ttl === undefined ? undefined : toMs(options.ttl, `${name} ttl`);

  if (options.context !== undefined && typeof options.context !== 'boolean')
    throw new TypeError(`${name}: context must be a boolean, got ${String(options.context)}`);

  return <This, A extends unknown[], R extends void | PromiseLike<unknown>>(
    value: Method<This, A, R> & ContextCheck<A, O['context']> & SkipCheck<R>,
    ctx: ClassMethodDecoratorContext<This, Method<This, A, R>>,
  ): Method<This, A, R> => {
    // Discovery binds instances, and the wrapper replaces the method by name.
    if (ctx.static || ctx.private)
      throw new TypeError(
        `${name} can't be used on ${ctx.static ? 'static' : 'private'} method ${String(ctx.name)}: ` +
          'lock-decorated methods are public instance methods',
      );

    const defs = ownList<MethodDef>(ctx.metadata, LOCKED);

    if (!defs.some((d) => d.key === ctx.name && d.owner === ctx.metadata))
      defs.push({ key: ctx.name, owner: ctx.metadata });

    // The second decorator on a method receives the first one's wrapper: add to its plan.
    const existing = plans.get(value);
    const plan: MethodPlan = existing ?? {
      method: ctx.name,
      length: value.length,
      key: undefined,
      context: false,
      oneInstance: undefined,
      withoutOverlapping: undefined,
    };

    if (plan[kind]) throw new TypeError(`${name} is applied twice to ${String(ctx.name)}`);

    if (options.key !== undefined) {
      if (plan.key !== undefined && plan.key !== options.key)
        throw new TypeError(
          `@OnOneInstance and @WithoutOverlapping on ${String(ctx.name)} share one key; got "${plan.key}" and "${options.key}"`,
        );

      plan.key = options.key;
    }

    if (options.context === true) {
      // The context goes in parameter `length - 1`. A default value or rest parameter
      // before it makes `length` 0, and there'd be no slot to fill.
      if (plan.length === 0)
        throw new TypeError(
          `${name} on ${String(ctx.name)}: context: true needs \`lock?: LockContext\` as the last parameter, ` +
            'with no default values or rest parameters before it',
        );

      plan.context = true;
    }

    plan[kind] = { ttl };

    if (existing) return value;

    const original = value as unknown as (...args: unknown[]) => unknown;

    const wrapper = function (this: This, ...args: unknown[]): Promise<unknown> {
      const runner = typeof this === 'object' && this !== null ? bindings.get(this) : undefined;

      if (!runner) {
        return Promise.reject(
          new LocksError(
            `${String(ctx.name)} is lock-decorated, but this object is not a provider of an app that imports LocksModule ` +
              '(or the app has not finished booting)',
          ),
        );
      }

      return runner.runDecorated(this as object, plan, original, args);
    };

    plans.set(wrapper, plan);

    return wrapper as unknown as Method<This, A, R>;
  };
}
