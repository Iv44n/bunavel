import { LocksError } from './errors';
import type { LockContext } from './interfaces/lock-context.interface';
import type { LocksLogger } from './interfaces/locks-logger.interface';
import type { MethodPlan } from './interfaces/method-plan.interface';
import type { Lock } from './lock';

export type Lease = { lock: Lock; lastStart: number };

/** @internal What a decorated run needs from the Locks service that runs it. */
export interface DecoratedRunHost {
  readonly logger: LocksLogger;
  /** Default lease length in ms. */
  readonly ttl: number;
  /** Decorated calls still running (awaited at shutdown). */
  readonly running: Set<Promise<unknown>>;
  /** True from onModuleDestroy: decorated calls skip. */
  isStopping(): boolean;
  ownership(key: string, ttl: number): Promise<Lease | undefined>;
  tryAcquire(key: string, ttl: number): Promise<Lock | null>;
}

/** @internal Called by the wrapper of a @OnOneInstance/@WithoutOverlapping method. */
export function runDecoratedMethod(
  host: DecoratedRunHost,
  instance: object,
  plan: MethodPlan,
  original: (...args: unknown[]) => unknown,
  args: unknown[],
): Promise<unknown> {
  const name = `${instance.constructor.name}.${String(plan.method)}`;

  if (host.isStopping()) {
    host.logger.debug(`${name} skipped: the application is shutting down`);

    return Promise.resolve(undefined);
  }

  const key = plan.key ?? name;
  const run = (async () => {
    let context: LockContext | undefined;

    if (plan.oneInstance) {
      const lease = await host.ownership(`${key}:owner`, plan.oneInstance.ttl ?? host.ttl);

      if (!lease) {
        host.logger.debug(`${name} skipped: another instance owns "${key}"`);

        return undefined;
      }

      lease.lastStart = performance.now();
      context = lease.lock.context;
    }

    let runLock: Lock | null = null;

    if (plan.withoutOverlapping) {
      runLock = await host.tryAcquire(key, plan.withoutOverlapping.ttl ?? host.ttl);

      if (!runLock) {
        host.logger.debug(`${name} skipped: "${key}" is already running`);

        return undefined;
      }

      context = runLock.context;
    }

    try {
      const callArgs = plan.context ? withContext(args, context!, plan.length, name) : args;

      return await original.apply(instance, callArgs);
    } finally {
      if (runLock)
        await runLock.release().catch((error: unknown) => {
          host.logger.warn(`releasing "${key}" after ${name} failed`, error);
        });
    }
  })();

  host.running.add(run);
  const forget = () => host.running.delete(run);

  run.then(forget, forget);

  return run;
}

const issued = new WeakSet<object>();

/**
 * Fill the method's `lock?: LockContext` slot (its last declared parameter, index
 * `length - 1`) when the caller left it out or passed undefined. Only for methods whose
 * decorator says `context: true`; the decorator's types make that slot an optional
 * LockContext. A slot holding anything else is refused rather than overwritten or
 * misread: it means a default parameter value before the context shifted `length`, or a
 * caller (such as an event emitter) passing more arguments than declared.
 */
function withContext(
  args: unknown[],
  context: LockContext,
  length: number,
  name: string,
): unknown[] {
  const i = length - 1;

  issued.add(context);
  const current = args[i];
  // A LockContext this package issued, forwarded by the caller (e.g. one decorated method
  // passing its own `lock` on): replace it with this method's, whose key and fencing token
  // are the ones this run holds. Keeping the caller's would fence writes with another key's
  // token.
  const forwarded = typeof current === 'object' && current !== null && issued.has(current);

  if (args.length <= i || current === undefined || forwarded) {
    const out = args.slice();

    out.length = Math.max(out.length, i + 1);
    out[i] = context;

    return out;
  }

  throw new LocksError(
    `${name}: its LockContext parameter (argument ${i + 1}) received ${typeof current}. ` +
      "Declare the context as the method's last parameter, with no default values before it, " +
      "and don't pass that argument",
  );
}
