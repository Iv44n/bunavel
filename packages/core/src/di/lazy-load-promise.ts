import type { ModuleRef } from './module-ref';

/** A built-in function: what `await` and Promise.all() pass to then(), never user code. */
const isNative = (fn: unknown): boolean =>
  typeof fn === 'function' &&
  /\{\s*\[native code\]\s*\}$/.test(Function.prototype.toString.call(fn));

/**
 * What `load()` returns: a Promise that tells the loader who waits for it. `await` and
 * `Promise.all()` call then() with built-in functions, in the waiter's async context: that
 * is a wait. A then() or catch() of your own isn't one by itself; it returns a promise of
 * the same kind, so awaiting that counts as waiting for the load. A load fired and forgotten
 * (`void load(...)`, `load(...).catch(log)`) is never seen as waited for.
 */
export class LoadPromise<T = ModuleRef> extends Promise<T> {
  // Promises then() derives internally are plain ones.
  static override get [Symbol.species](): PromiseConstructor {
    return Promise;
  }

  /** @internal Called when someone waits: who is in the current async context. */
  onWait: (() => void) | undefined;

  // oxlint-disable-next-line unicorn/no-thenable -- a Promise subclass: then() is the point
  override then<A = T, B = never>(
    onFulfilled?: ((value: T) => A | PromiseLike<A>) | null,
    onRejected?: ((reason: unknown) => B | PromiseLike<B>) | null,
  ): Promise<A | B> {
    if (isNative(onFulfilled)) {
      this.onWait?.();

      return super.then(onFulfilled, onRejected);
    }

    const out = super.then(onFulfilled, onRejected);
    const derived = new LoadPromise<A | B>((resolve, reject) => {
      Promise.prototype.then.call(out, resolve, reject);
    });

    derived.onWait = this.onWait;

    return derived;
  }
}
