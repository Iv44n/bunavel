import { ownList } from '@bunavel/core/internal';
import { toMs, type Duration } from './duration';
import { LocksError } from './errors';
import type { LockContext } from './lock';

const LOCKED = Symbol.for('bunavel:locks:methods');
const LEADER = Symbol.for('bunavel:locks:leader');

export interface LockDecoratorOptions {
  /**
   * Lock key, shared by every instance of the app. Default `ClassName.method`. With both
   * decorators on one method, give it once (or the same on both).
   */
  key?: string;
  /** Lease length. Default: LocksModule's `ttl`. Renewed every `ttl / 3` while held. */
  ttl?: Duration;
  /**
   * Pass the lock's context (fencing token, signal) to the method, in its last parameter,
   * which must then be declared `lock?: LockContext`. Default false: arguments are passed
   * through untouched. With both decorators on a method, set it on each. Don't give an
   * earlier parameter a default value: it shrinks `length`, which locates the slot. With no
   * parameter left before it, that fails at class definition; otherwise the first call
   * throws, because a real argument sits in the computed slot.
   */
  context?: boolean;
}

/** @internal What a decorated method does, captured by its wrapper. */
export interface MethodPlan {
  readonly method: string | symbol;
  /** The original method's `length`: where its trailing LockContext parameter sits. */
  readonly length: number;
  key: string | undefined;
  /** Fill the trailing `lock?: LockContext` parameter. */
  context: boolean;
  oneInstance: { ttl: number | undefined } | undefined;
  withoutOverlapping: { ttl: number | undefined } | undefined;
}

/** @internal The Locks service, as decorated methods see it. */
export interface DecoratedRunner {
  runDecorated(
    instance: object,
    plan: MethodPlan,
    original: (...args: unknown[]) => unknown,
    args: unknown[],
  ): Promise<unknown>;
}

/** @internal Which Locks service runs each provider instance's decorated methods. */
export const bindings = new WeakMap<object, DecoratedRunner>();

const plans = new WeakMap<Function, MethodPlan>();

interface MethodDef {
  key: string | symbol;
  owner: object;
}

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

function lockDecorator<O extends LockDecoratorOptions>(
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

/**
 * Run this method on one instance of the app at a time (Nest's `@OnOneInstance()`). Made for
 * `@Cron`/`@Interval`/`@Timeout`, which fire on every instance, and works on any provider
 * method. The first instance to call it takes a lease named `<key>:owner` and keeps it
 * (renewing) while it is up, so it runs every later call too; other instances skip the call
 * (resolving undefined, with a debug log). If the owner dies, its lease expires after `ttl`
 * and the next instance to call takes over. On shutdown the lease is handed back.
 *
 * Calls on the owner can overlap each other; add `@WithoutOverlapping()` to prevent that.
 * With `{ context: true }`, its last parameter `lock?: LockContext` gets the fencing token and
 * signal. A subclass override that calls `super` with the same key is skipped by its own
 * lock (locks are not reentrant): give the override its own `key`.
 */
export function OnOneInstance<const O extends LockDecoratorOptions = {}>(options: O = {} as O) {
  return lockDecorator('oneInstance', options);
}

/**
 * Never run this method twice at once, across every instance (Nest's `@WithoutOverlapping()`).
 * Each call takes the lock `<key>` for its run (renewing it), and a call that finds it held
 * is skipped (resolving undefined, with a debug log). With `@OnOneInstance()`, both use the
 * same key. With `{ context: true }`, a trailing `lock?: LockContext` gets this run's lock.
 * Not reentrant: an override calling `super` under the same key would skip it.
 */
export function WithoutOverlapping<const O extends LockDecoratorOptions = {}>(
  options: O = {} as O,
) {
  return lockDecorator('withoutOverlapping', options);
}

export type LeadershipLostReason =
  /** The lease was lost (renewal refused, or its ttl passed without one). */
  | 'lost'
  /** The application is shutting down; leadership is handed over. */
  | 'shutdown'
  /** `onLeadershipAcquired` threw; this instance stepped down. */
  | 'error';

/** Hooks of a `@LeaderElection` provider. Both are optional; implement at least one. */
export interface LeaderHooks {
  /** Called when this instance becomes leader. `lock.signal` aborts if leadership is lost. */
  onLeadershipAcquired?(lock: LockContext): unknown;
  /**
   * Called when this instance stops being leader. For 'shutdown' and 'error', it runs
   * before the lease is released, so no other instance leads yet. For 'lost', the lease is
   * already gone and another instance may lead by then. `lock.signal` has aborted in every
   * case, possibly while onLeadershipAcquired is still running.
   */
  onLeadershipLost?(reason: LeadershipLostReason): unknown;
}

/** @internal */
export interface LeaderDef {
  key: string;
  ttl: number | undefined;
}

/**
 * Keep this singleton provider active on one instance of the app (Nest's
 * `@LeaderElection()`). Election starts at bootstrap: the instance that takes the lease
 * `key` is leader and gets `onLeadershipAcquired(lock)`; the others retry every `ttl / 3`.
 * When the leader closes it gets `onLeadershipLost('shutdown')` and releases the lease; when
 * it dies, the lease expires after `ttl` and another instance takes over.
 */
export function LeaderElection(key: string, options: { ttl?: Duration } = {}) {
  if (typeof key !== 'string' || key === '')
    throw new TypeError(`@LeaderElection: key must be a non-empty string, got ${String(key)}`);
  const ttl = options.ttl === undefined ? undefined : toMs(options.ttl, '@LeaderElection ttl');
  return <C extends abstract new (...args: never[]) => LeaderHooks>(
    _target: C,
    ctx: ClassDecoratorContext<C>,
  ): void => {
    ctx.metadata[LEADER] = { key, ttl } satisfies LeaderDef;
  };
}

/** @internal Methods with @OnOneInstance/@WithoutOverlapping on a class (inherited too). */
export function getLockedMethods(target: Function): MethodDef[] {
  const meta = target[Symbol.metadata];
  return (meta?.[LOCKED] as MethodDef[] | undefined) ?? [];
}

/** @internal The class's own @LeaderElection (a subclass is not a second candidate). */
export function getLeader(target: Function): LeaderDef | undefined {
  const meta = target[Symbol.metadata];
  return meta && Object.hasOwn(meta, LEADER) ? (meta[LEADER] as LeaderDef) : undefined;
}
